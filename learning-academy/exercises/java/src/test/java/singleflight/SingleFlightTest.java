package singleflight;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Timeout(30)
class SingleFlightTest {

    private static final Duration WAIT = Duration.ofSeconds(10);
    /** Dedicated threads: the common pool may have a single worker on small machines. */
    private static final ExecutorService ASYNC = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r);
        t.setDaemon(true);
        return t;
    });

    @Test
    void twoHundredConcurrentCallersOfOneColdKeyLoadOnce() throws Exception {
        SingleFlight<String, String> flight = new SingleFlight<>();
        AtomicInteger loads = new AtomicInteger();
        AtomicInteger arrived = new AtomicInteger();
        int callers = 200;
        ExecutorService pool = Executors.newFixedThreadPool(callers);
        try {
            List<Future<String>> results = new ArrayList<>();
            for (int i = 0; i < callers; i++) {
                results.add(pool.submit(() -> {
                    arrived.incrementAndGet();
                    return flight.execute("event-1", WAIT, () -> {
                        loads.incrementAndGet();
                        // Hold the flight open until every caller has arrived, plus a margin.
                        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                        while (arrived.get() < callers && System.nanoTime() < deadline) Thread.onSpinWait();
                        sleep(200);
                        return "payload";
                    });
                }));
            }
            for (Future<String> f : results) assertThat(f.get(20, TimeUnit.SECONDS)).isEqualTo("payload");
            assertThat(loads.get()).isEqualTo(1);
            assertThat(flight.inflight()).isZero();
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void differentKeysLoadAtTheSameTime() throws Exception {
        SingleFlight<String, String> flight = new SingleFlight<>();
        // Each loader waits for the other one: this only completes if both loaders run concurrently.
        CyclicBarrier bothLoading = new CyclicBarrier(2);
        CompletableFuture<String> a = CompletableFuture.supplyAsync(() -> flight.execute("a", WAIT, () -> {
            await(bothLoading);
            return "A";
        }), ASYNC);
        CompletableFuture<String> b = CompletableFuture.supplyAsync(() -> flight.execute("b", WAIT, () -> {
            await(bothLoading);
            return "B";
        }), ASYNC);
        assertThat(a.get(10, TimeUnit.SECONDS)).isEqualTo("A");
        assertThat(b.get(10, TimeUnit.SECONDS)).isEqualTo("B");
    }

    @Test
    void aLeaderFailureReachesEveryFollowerAndDoesNotPoisonTheKey() throws Exception {
        SingleFlight<String, String> flight = new SingleFlight<>();
        CountDownLatch leaderStarted = new CountDownLatch(1);
        CountDownLatch releaseLeader = new CountDownLatch(1);

        CompletableFuture<String> leader = CompletableFuture.supplyAsync(() -> flight.execute("k", WAIT, () -> {
            leaderStarted.countDown();
            awaitLatch(releaseLeader);
            throw new IllegalStateException("database down");
        }), ASYNC);
        assertThat(leaderStarted.await(5, TimeUnit.SECONDS)).isTrue();
        List<CompletableFuture<String>> followers = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            followers.add(CompletableFuture.supplyAsync(() -> flight.execute("k", WAIT, () -> "should not run"), ASYNC));
        }
        sleep(200);
        releaseLeader.countDown();

        assertThatThrownBy(() -> leader.get(5, TimeUnit.SECONDS)).hasCauseInstanceOf(IllegalStateException.class);
        for (CompletableFuture<String> f : followers) {
            assertThatThrownBy(() -> f.get(5, TimeUnit.SECONDS))
                    .hasCauseInstanceOf(IllegalStateException.class)
                    .hasRootCauseMessage("database down");
        }
        assertThat(flight.inflight()).isZero();
        assertThat(flight.execute("k", WAIT, () -> "recovered")).isEqualTo("recovered");
    }

    @Test
    void aFollowerThatTimesOutGivesUpAloneAndTheLeaderStillFinishes() throws Exception {
        SingleFlight<String, String> flight = new SingleFlight<>();
        CountDownLatch leaderStarted = new CountDownLatch(1);
        CountDownLatch releaseLeader = new CountDownLatch(1);

        CompletableFuture<String> leader = CompletableFuture.supplyAsync(() -> flight.execute("slow", WAIT, () -> {
            leaderStarted.countDown();
            awaitLatch(releaseLeader);
            return "late value";
        }), ASYNC);
        assertThat(leaderStarted.await(5, TimeUnit.SECONDS)).isTrue();

        assertThatThrownBy(() -> flight.execute("slow", Duration.ofMillis(50), () -> "should not run"))
                .isInstanceOf(FollowerTimeoutException.class);

        releaseLeader.countDown();
        assertThat(leader.get(5, TimeUnit.SECONDS)).isEqualTo("late value");
        assertThat(flight.inflight()).isZero();
    }

    @Test
    void itIsNotACacheSequentialCallsLoadAgain() {
        SingleFlight<String, Integer> flight = new SingleFlight<>();
        AtomicInteger loads = new AtomicInteger();
        flight.execute("k", WAIT, loads::incrementAndGet);
        flight.execute("k", WAIT, loads::incrementAndGet);
        assertThat(loads.get()).isEqualTo(2);
    }

    private static void sleep(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void await(CyclicBarrier barrier) {
        try {
            barrier.await(5, TimeUnit.SECONDS);
        } catch (Exception e) {
            throw new IllegalStateException("the other key never started loading: is there a global lock?", e);
        }
    }

    private static void awaitLatch(CountDownLatch latch) {
        try {
            latch.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
