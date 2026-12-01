package com.jay.outdoor.activity.readcache;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Local single-flight, with latches and barriers instead of sleeps. */
class LocalSingleFlightTests {

    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final ReadCacheMetrics metrics = new ReadCacheMetrics(registry);
    private final LocalSingleFlight<UUID, String> flights = new LocalSingleFlight<>(metrics);

    private double count(String name) {
        return registry.find(name).counters().stream().mapToDouble(c -> c.count()).sum();
    }

    @Test
    void twoHundredConcurrentCallersOfOneColdKeyRunTheLoaderOnce() throws Exception {
        UUID key = UUID.randomUUID();
        AtomicInteger loads = new AtomicInteger();
        CountDownLatch leaderRunning = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(200);
        try {
            List<Future<LocalSingleFlight.Flight<String>>> results = new ArrayList<>();
            // The leader first, so that it is certainly inside the loader while the others arrive.
            results.add(pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> {
                loads.incrementAndGet();
                leaderRunning.countDown();
                await(release);
                return "value";
            })));
            assertTrue(leaderRunning.await(5, TimeUnit.SECONDS));
            for (int i = 0; i < 199; i++) {
                results.add(pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> {
                    loads.incrementAndGet();
                    return "second loader must never run";
                })));
            }
            // All 199 are followers waiting on the leader before it is allowed to finish.
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (count("otc.cache.rebuild.followers") < 199 && System.nanoTime() < deadline) {
                Thread.sleep(2);
            }
            assertEquals(199, count("otc.cache.rebuild.followers"));
            release.countDown();

            int leaders = 0;
            int followers = 0;
            for (Future<LocalSingleFlight.Flight<String>> f : results) {
                LocalSingleFlight.Flight<String> flight = f.get(5, TimeUnit.SECONDS);
                assertEquals("value", flight.value());
                if (flight.role() == LocalSingleFlight.Role.LEADER) leaders++;
                else followers++;
            }
            assertEquals(1, loads.get(), "exactly one loader execution");
            assertEquals(1, leaders);
            assertEquals(199, followers);
            assertEquals(0, flights.inflightCount(), "the in-flight map is empty again");
            assertEquals(0, metrics.inflight());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void unrelatedKeysRebuildConcurrentlyBecauseThereIsNoGlobalLock() throws Exception {
        int keys = 5;
        CyclicBarrier allInsideTheirLoaders = new CyclicBarrier(keys);   // would time out if rebuilds were serialised
        ExecutorService pool = Executors.newFixedThreadPool(keys * 20);
        try {
            List<UUID> ids = new ArrayList<>();
            for (int i = 0; i < keys; i++) ids.add(UUID.randomUUID());
            AtomicInteger loads = new AtomicInteger();
            List<Future<LocalSingleFlight.Flight<String>>> futures = new ArrayList<>();
            for (UUID id : ids) {
                for (int i = 0; i < 20; i++) {
                    futures.add(pool.submit(() -> flights.execute(id, Duration.ofSeconds(10), () -> {
                        loads.incrementAndGet();
                        try {
                            allInsideTheirLoaders.await(5, TimeUnit.SECONDS);
                            // Hold every leader until all 95 other callers have joined as followers,
                            // so no caller can arrive after a leader finished and lead again.
                            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
                            while (count("otc.cache.rebuild.followers") < keys * 19 && System.nanoTime() < deadline) {
                                Thread.sleep(2);
                            }
                        } catch (Exception e) {
                            throw new IllegalStateException("loaders were serialised", e);
                        }
                        return id.toString();
                    })));
                }
            }
            for (Future<LocalSingleFlight.Flight<String>> f : futures) {
                f.get(10, TimeUnit.SECONDS);
            }
            assertEquals(keys, loads.get(), "one loader per key");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheNextCall() throws Exception {
        UUID key = UUID.randomUUID();
        CountDownLatch leaderRunning = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(21);
        try {
            Future<?> leader = pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> {
                leaderRunning.countDown();
                await(release);
                throw new IllegalStateException("origin down");
            }));
            leaderRunning.await(5, TimeUnit.SECONDS);
            List<Future<?>> followers = new ArrayList<>();
            for (int i = 0; i < 20; i++) {
                followers.add(pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> "unused")));
            }
            long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
            while (count("otc.cache.rebuild.followers") < 20 && System.nanoTime() < deadline) {
                Thread.sleep(2);
            }
            release.countDown();
            assertEquals("origin down", rootMessage(assertThrows(ExecutionException.class, () -> leader.get(5, TimeUnit.SECONDS))));
            for (Future<?> f : followers) {
                assertEquals("origin down", rootMessage(assertThrows(ExecutionException.class, () -> f.get(5, TimeUnit.SECONDS))));
            }
            assertEquals(0, flights.inflightCount(), "a failed rebuild is removed");
            assertEquals(1, count("otc.cache.rebuild.failures"));
            // The next call is a fresh leader and succeeds.
            LocalSingleFlight.Flight<String> retry = flights.execute(key, Duration.ofSeconds(1), () -> "recovered");
            assertEquals("recovered", retry.value());
            assertEquals(LocalSingleFlight.Role.LEADER, retry.role());
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aFollowerThatTimesOutGivesUpAloneAndTheSharedWorkIsNotCancelled() throws Exception {
        UUID key = UUID.randomUUID();
        CountDownLatch leaderRunning = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(3);
        try {
            Future<LocalSingleFlight.Flight<String>> leader = pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> {
                leaderRunning.countDown();
                await(release);
                return "done";
            }));
            leaderRunning.await(5, TimeUnit.SECONDS);
            Future<LocalSingleFlight.Flight<String>> patient = pool.submit(() -> flights.execute(key, Duration.ofSeconds(10), () -> "x"));
            while (count("otc.cache.rebuild.followers") < 1) Thread.sleep(2);

            assertThrows(RebuildWaitTimeoutException.class,
                    () -> flights.execute(key, Duration.ofMillis(50), () -> "x"), "the impatient follower times out");

            release.countDown();
            assertEquals("done", leader.get(5, TimeUnit.SECONDS).value());
            assertEquals("done", patient.get(5, TimeUnit.SECONDS).value(), "the other follower still gets the result");
            assertEquals(0, flights.inflightCount());
        } finally {
            pool.shutdownNow();
        }
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static String rootMessage(Throwable t) {
        Throwable c = t;
        while (c.getCause() != null) c = c.getCause();
        return c.getMessage();
    }
}
