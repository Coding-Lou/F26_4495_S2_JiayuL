package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.dto.GroupEventDetail;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.service.GroupEventQueryService;
import com.jay.outdoor.activity.support.TestRedis;
import com.zaxxer.hikari.HikariDataSource;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The four-layer read path against real PostgreSQL and Redis. Every "instance" is a
 * {@link ReadCacheStack} with its own Caffeine and metrics; origin loads are the number of
 * statements really sent to PostgreSQL for the event metadata.
 */
class EventDetailCacheIntegrationTests extends AbstractReadCacheTest {

    private static ReadCacheTestProps p() {
        return ReadCacheTestProps.defaults();
    }

    private static String title(ReadCacheStack s, UUID id) {
        return s.cache.get(id).orElseThrow().title();
    }

    // ---- cold and warm -------------------------------------------------------------------------

    @Test
    void aColdReadLoadsPostgresOnceAndWarmReadsNeverTouchIt() {
        UUID id = newEvent("cold").getId();
        ReadCacheStack s = stack(p());

        assertEquals("cold", title(s, id));
        assertEquals(1, s.originLoads(), "the cold read is the only PostgreSQL load");
        for (int i = 0; i < 50; i++) {
            assertEquals("cold", title(s, id));
        }
        assertEquals(1, s.originLoads(), "50 warm reads sent no statement to PostgreSQL");
        assertEquals(1, s.count("otc.cache.reads", "resource", "event_detail", "source", "origin"));
        assertEquals(50, s.count("otc.cache.reads", "resource", "event_detail", "source", "l1"));
        assertEquals(1, s.l1.get(id).orElseThrow().revision());
        assertEquals(1, s.l2.dataRevision(id).orElseThrow());
        assertEquals(1, s.l2.fence(id).orElseThrow(), "the fence was initialised from the database revision");
        assertEquals(1, s.count("otc.cache.fence.recovery"), "a missing fence is recovered, not trusted");
    }

    @Test
    void anL1MissIsServedFromRedisWithoutPostgres() {
        UUID id = newEvent("l2").getId();
        ReadCacheStack s = stack(p());
        title(s, id);
        s.l1.evict(id);
        assertEquals("l2", title(s, id));
        assertEquals(1, s.originLoads());
        assertEquals(1, s.count("otc.cache.reads", "resource", "event_detail", "source", "l2"));
        assertEquals(1, s.count("otc.cache.requests", "resource", "event_detail", "layer", "l2", "outcome", "hit"));
    }

    @Test
    void anExpiredL1EntryIsRebuiltFromRedis() throws Exception {
        UUID id = newEvent("expiry").getId();
        ReadCacheTestProps props = p();
        props.l1Ttl = Duration.ofMillis(200);
        ReadCacheStack s = stack(props);
        title(s, id);
        Thread.sleep(350);
        assertTrue(s.l1.get(id).isEmpty(), "expired");
        assertEquals("expiry", title(s, id));
        assertEquals(1, s.originLoads());
    }

    @Test
    void theCachedResponseIsIdenticalToTheDatabaseResponse() {
        GroupEvent event = newEvent("parity");
        jdbc.update("UPDATE group_events SET seats_taken = 3 WHERE id = ?", event.getId());
        ReadCacheStack s = stack(p());
        GroupEventQueryService cached = new GroupEventQueryService(events, registrations, Clock.systemUTC(),
                s.cache, s.seats, s.lists, s.props, tx);
        GroupEventQueryService database = new GroupEventQueryService(events, registrations, Clock.systemUTC());
        GroupEventDetail fromCache = cached.get(event.getId());
        assertEquals(database.get(event.getId()), fromCache);
        assertEquals(3, fromCache.registeredCount());
        assertEquals(fromCache, cached.get(event.getId()), "and again from L1");
    }

    @Test
    void theSeatCountIsCachedSeparatelyAndNeverInvalidatesTheMetadata() {
        GroupEvent event = newEvent("seats");
        UUID id = event.getId();
        ReadCacheStack s = stack(p());
        GroupEventQueryService service = new GroupEventQueryService(events, registrations, Clock.systemUTC(),
                s.cache, s.seats, s.lists, s.props, tx);
        assertEquals(0, service.get(id).registeredCount());
        jdbc.update("UPDATE group_events SET seats_taken = 4 WHERE id = ?", id);      // a registration was persisted
        s.seats.evict(id);                                                            // (or the 1 s TTL passed)
        assertEquals(4, service.get(id).registeredCount());
        assertEquals(1, s.originLoads(), "the metadata was not reloaded for a seat change");
        assertEquals(1, revisionOf(id), "and its revision did not move");
        assertEquals(1, s.count("otc.cache.origin.loads", "resource", "event_seats") - 1,
                "the seat count was read twice (before and after), nothing else");
    }

    // ---- stampede ------------------------------------------------------------------------------

    @Test
    void twoHundredReadersOfOneColdKeyCauseOneOriginLoadWhenTheyAllArriveWhileTheLeaderRebuilds() throws Exception {
        UUID id = newEvent("stampede").getId();
        ReadCacheStack s = stack(p());
        CacheLabControls.Gate gate = s.controls.arm(id);                 // hold the leader after its origin load

        Future<String> leader = async(() -> title(s, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)), "the leader reached the pause");
        List<Future<String>> followers = new ArrayList<>();
        for (int i = 0; i < 199; i++) {
            followers.add(async(() -> title(s, id)));
        }
        await("199 followers joined the local flight",
                () -> s.count("otc.cache.rebuild.followers", "scope", "local") == 199);
        s.controls.release(id);

        assertEquals("stampede", leader.get(10, TimeUnit.SECONDS));
        for (Future<String> f : followers) {
            assertEquals("stampede", f.get(10, TimeUnit.SECONDS));
        }
        assertEquals(1, s.originLoads(), "ONE authoritative rebuild for 200 concurrent readers");
        assertEquals(1, s.count("otc.cache.rebuild.leaders", "scope", "local"));
        assertEquals(199, s.count("otc.cache.reads", "resource", "event_detail", "source", "coalesced"));
        assertEquals(1, s.count("otc.cache.lock.acquired"));
        assertEquals(0, s.metrics.inflight());
    }

    @Test
    void twoHundredSimultaneousReadersStillCauseOneOriginLoad() throws Exception {
        UUID id = newEvent("barrier").getId();
        ReadCacheStack s = stack(p());
        CyclicBarrier start = new CyclicBarrier(200);
        List<Future<String>> all = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            all.add(async(() -> {
                start.await(10, TimeUnit.SECONDS);
                return title(s, id);
            }));
        }
        for (Future<String> f : all) {
            assertEquals("barrier", f.get(20, TimeUnit.SECONDS));
        }
        assertEquals(1, s.originLoads());
        double served = s.count("otc.cache.reads", "resource", "event_detail", "source", "origin")
                + s.count("otc.cache.reads", "resource", "event_detail", "source", "coalesced")
                + s.count("otc.cache.reads", "resource", "event_detail", "source", "l1")
                + s.count("otc.cache.reads", "resource", "event_detail", "source", "l2");
        assertEquals(200, served, "every logical read is accounted for by exactly one source");
    }

    @Test
    void severalColdKeysRebuildInParallelWithOneLoadEach() throws Exception {
        int keys = 10;
        List<UUID> ids = new ArrayList<>();
        for (int i = 0; i < keys; i++) ids.add(newEvent("multi-" + i).getId());
        ReadCacheStack s = stack(p());
        CyclicBarrier start = new CyclicBarrier(keys * 20);
        List<Future<String>> all = new ArrayList<>();
        for (UUID id : ids) {
            for (int i = 0; i < 20; i++) {
                all.add(async(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return title(s, id);
                }));
            }
        }
        for (Future<String> f : all) f.get(20, TimeUnit.SECONDS);
        assertEquals(keys, s.originLoads());
    }

    @Test
    void theBaselineStrategiesHitPostgresMoreOftenThanTheCoalescedOne() throws Exception {
        UUID id = newEvent("baseline").getId();
        ReadCacheStack uncached = stack(p());
        uncached.controls.strategy(CacheLabControls.Strategy.UNCACHED);
        for (int i = 0; i < 40; i++) title(uncached, id);
        assertEquals(40, uncached.originLoads(), "UNCACHED: every read is an origin load");

        ReadCacheStack herd = stack(p());
        herd.controls.strategy(CacheLabControls.Strategy.UNCOALESCED);
        CacheLabControls.Gate gate = herd.controls.arm(id);
        Future<String> first = async(() -> title(herd, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)));
        List<Future<String>> others = new ArrayList<>();
        for (int i = 0; i < 49; i++) others.add(async(() -> title(herd, id)));
        for (Future<String> f : others) f.get(20, TimeUnit.SECONDS);
        herd.controls.release(id);
        first.get(10, TimeUnit.SECONDS);
        assertTrue(herd.originLoads() >= 2, "no coalescing: the herd reached PostgreSQL " + herd.originLoads() + " times");
        assertEquals(0, herd.count("otc.cache.rebuild.leaders", "scope", "local"), "UNCOALESCED has no leader");
    }

    // ---- version fencing (the exact scenario of the specification) -----------------------------

    @Test
    void aStaleRebuildIsRejectedByRedisAndNeverReachesCaffeine() throws Exception {
        UUID id = newEvent("v1").getId();
        ReadCacheTestProps props = p();
        props.maxAttempts = 1;                                           // no second attempt: observe the rejection itself
        ReadCacheStack s = stack(props);
        drain(s);                                                        // fence = 1

        CacheLabControls.Gate gate = s.controls.arm(id);
        Future<String> readerA = async(() -> title(s, id));              // 1. Reader A reads version 1 ...
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)));           // 2. ... and is paused before populating
        assertEquals(1, gate.loadedRevision());
        assertTrue(s.l2.get(id).isEmpty());
        assertTrue(s.l1.get(id).isEmpty());

        jdbc.update("UPDATE group_events SET title = 'v2' WHERE id = ?", id);   // 3. Writer B commits version 2
        assertEquals(2, revisionOf(id));
        drain(s);                                                        // 4. the version-advancing invalidation
        assertEquals(2, s.l2.fence(id).orElseThrow(), "the fence advanced to 2");
        assertEquals(2, s.l1.watermark(id));

        s.controls.release(id);                                          // 5. Reader A resumes and tries to populate version 1
        assertEquals("v1", readerA.get(10, TimeUnit.SECONDS), "A answers with what it read; it is not cached");
        assertEquals(1, s.count("otc.cache.fence.rejected", "reason", "stale_version"),   // 6. Redis rejects it
                "the population of version 1 was rejected as stale");
        assertTrue(s.l2.get(id).isEmpty(), "Redis holds no obsolete payload");
        assertTrue(s.l1.get(id).isEmpty(), "7. Caffeine was NOT populated with the obsolete version");

        assertEquals("v2", title(s, id));                                // 8. the next read obtains version 2
        assertEquals(2, s.l1.get(id).orElseThrow().revision());
        assertEquals(2, s.l2.dataRevision(id).orElseThrow());
    }

    @Test
    void withTheDefaultRetryAReaderWhoseRebuildWasRejectedReturnsTheNewVersion() throws Exception {
        UUID id = newEvent("before").getId();
        ReadCacheStack s = stack(p());
        drain(s);
        CacheLabControls.Gate gate = s.controls.arm(id);
        Future<String> reader = async(() -> title(s, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)));
        jdbc.update("UPDATE group_events SET title = 'after' WHERE id = ?", id);
        drain(s);
        s.controls.release(id);
        assertEquals("after", reader.get(10, TimeUnit.SECONDS), "one bounded retry reads the committed version");
        assertEquals(1, s.count("otc.cache.fence.rejected", "reason", "stale_version"));
        assertEquals(2, s.l1.get(id).orElseThrow().revision());
    }

    @Test
    void duplicateAndOutOfOrderInvalidationsDoNotRegressAWarmCache() {
        UUID id = newEvent("order").getId();
        ReadCacheStack s = stack(p());
        title(s, id);
        jdbc.update("UPDATE group_events SET title = 'two' WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET title = 'three' WHERE id = ?", id);
        drain(s);                                                        // delivers 1, 2, 3 in order
        assertEquals("three", title(s, id));
        double loadsAfterRebuild = s.originLoads();
        // The same notifications arrive again and in the wrong order.
        s.l2.invalidate(id, 2);
        s.l1.invalidate(id, 2);
        s.l2.invalidate(id, 3);
        s.l1.invalidate(id, 3);
        s.l2.invalidate(id, 1);
        s.l1.invalidate(id, 1);
        assertEquals(3, s.l2.fence(id).orElseThrow());
        assertEquals(3, s.l1.get(id).orElseThrow().revision(), "old and duplicate invalidations removed nothing");
        assertEquals("three", title(s, id));
        assertEquals(loadsAfterRebuild, s.originLoads(), "the redelivered notifications caused no extra PostgreSQL load");
    }

    // ---- negative caching ----------------------------------------------------------------------

    @Test
    void anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated() {
        UUID id = UUID.randomUUID();
        ReadCacheTestProps props = p();
        props.l1NegativeTtl = Duration.ofSeconds(30);
        ReadCacheStack s = stack(props);
        assertTrue(s.cache.get(id).isEmpty());
        for (int i = 0; i < 20; i++) {
            assertTrue(s.cache.get(id).isEmpty());
        }
        assertEquals(1, s.originLoads(), "21 reads of a missing event: one PostgreSQL load");
        assertEquals(20, s.count("otc.cache.negative.hits", "layer", "l1"));

        insertEvent(id, "now exists");                                   // creation commits (revision 1, outbox row)
        assertTrue(s.cache.get(id).isEmpty(), "inside the commit-to-invalidation window the negative entry still answers");
        drain(s);                                                        // the relay delivers the creation
        assertEquals("now exists", title(s, id), "the negative entry no longer masks the new event");
    }

    @Test
    void manyDistinctUnknownIdsCannotGrowCaffeineBeyondItsBound() {
        ReadCacheTestProps props = p();
        props.l1MaxSize = 40;
        ReadCacheStack s = stack(props);
        for (int i = 0; i < 300; i++) {
            assertTrue(s.cache.get(UUID.randomUUID()).isEmpty());
        }
        s.l1.cleanUp();
        assertTrue(s.l1.estimatedSize() <= 40, "size " + s.l1.estimatedSize());
    }

    // ---- Redis failure ---------------------------------------------------------------------------

    @Test
    void whenRedisIsUnavailableWarmReadsStayInL1AndColdReadsFallBackThroughOneBoundedLoad() throws Exception {
        UUID id = newEvent("outage").getId();
        ReadCacheStack s = stack(p());
        drain(s);
        title(s, id);
        double loads = s.originLoads();

        s.controls.failRedisReads(Duration.ofSeconds(30));               // the read-cache Redis client fails
        for (int i = 0; i < 20; i++) assertEquals("outage", title(s, id));
        assertEquals(loads, s.originLoads(), "valid L1 entries are served without Redis");

        s.l1.evict(id);                                                  // now a cold read, with Redis down
        CyclicBarrier start = new CyclicBarrier(100);
        List<Future<String>> all = new ArrayList<>();
        for (int i = 0; i < 100; i++) {
            all.add(async(() -> {
                start.await(10, TimeUnit.SECONDS);
                return title(s, id);
            }));
        }
        for (Future<String> f : all) assertEquals("outage", f.get(20, TimeUnit.SECONDS));
        assertEquals(loads + 1, s.originLoads(), "local single-flight kept the fallback to ONE PostgreSQL load");
        assertEquals(1, s.count("otc.cache.fallback.origin", "reason", "redis_unavailable"));

        s.controls.clearRedisFault();                                    // recovery
        s.l2.resetCircuit();
        s.l1.evict(id);
        assertEquals("outage", title(s, id));
        assertEquals(loads + 1, s.originLoads(), "Redis is back: the entry written earlier is served from L2");
        assertEquals(1, s.count("otc.cache.reads", "resource", "event_detail", "source", "l2"));
    }

    @Test
    void aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards() throws Exception {
        UUID id = newEvent("paused").getId();
        ReadCacheStack s = stack(p());
        title(s, id);
        s.l1.evict(id);
        var docker = TestRedis.INSTANCE.getDockerClient();
        String container = TestRedis.INSTANCE.getContainerId();
        docker.pauseContainerCmd(container).exec();
        try {
            long start = System.nanoTime();
            assertEquals("paused", title(s, id), "the read succeeds from PostgreSQL");
            long elapsed = Duration.ofNanos(System.nanoTime() - start).toMillis();
            assertTrue(elapsed < 3_000, "bounded by the 300 ms command timeout, was " + elapsed + " ms");
            assertTrue(s.count("otc.cache.redis.errors", "op", "get") >= 1);
            assertTrue(s.count("otc.cache.fallback.origin", "reason", "redis_unavailable") >= 1);
        } finally {
            docker.unpauseContainerCmd(container).exec();
        }
        s.l2.resetCircuit();
        s.l1.evict(id);
        await("Redis serves the cache again", () -> {
            try {
                s.l2.get(id);
                return true;
            } catch (CacheRedisUnavailableException e) {
                s.l2.resetCircuit();
                return false;
            }
        });
        assertEquals("paused", title(s, id));
    }

    @Test
    void theOriginBulkheadRefusesInsteadOfLettingFallbackLoadsPileUpOnTheDatabase() throws Exception {
        UUID id = newEvent("bulkhead").getId();
        ReadCacheTestProps props = p();
        props.maxConcurrent = 2;
        props.acquireTimeout = Duration.ofMillis(150);
        ReadCacheStack s = stack(props);
        CountDownLatch occupied = new CountDownLatch(2);
        CountDownLatch release = new CountDownLatch(1);
        for (int i = 0; i < 2; i++) {
            async(() -> s.origin.withPermit(() -> {
                occupied.countDown();
                try {
                    release.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return null;
            }));
        }
        assertTrue(occupied.await(5, TimeUnit.SECONDS));
        assertThrows(CacheOriginSaturatedException.class, () -> s.cache.get(id));
        assertEquals(1, s.count("otc.cache.fallback.rejected"));
        assertEquals(0, s.originLoads(), "no statement was sent while the bulkhead was full");
        release.countDown();
        await("permits are free again", () -> s.origin.activeLoads() == 0);
        assertEquals("bulkhead", title(s, id));
    }

    @Test
    void aFenceRecoveryRefusedByTheBulkheadStillReturnsTheLoadedEventUncached() throws Exception {
        UUID id = newEvent("fence-bulkhead").getId();
        ReadCacheTestProps props = p();
        props.maxConcurrent = 1;
        props.acquireTimeout = Duration.ofMillis(150);
        ReadCacheStack s = stack(props);                                  // no relay drain: the fence of this event is missing
        CacheLabControls.Gate gate = s.controls.arm(id);                  // pause AFTER the metadata load, BEFORE the population
        Future<String> reader = async(() -> title(s, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)));

        CountDownLatch occupied = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        async(() -> s.origin.withPermit(() -> {                           // the only permit is now busy
            occupied.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return null;
        }));
        assertTrue(occupied.await(5, TimeUnit.SECONDS));
        s.controls.release(id);                                           // the population finds no fence and needs the revision query

        assertEquals("fence-bulkhead", reader.get(10, TimeUnit.SECONDS),
                "the event was loaded correctly: a refused recovery query must not turn it into an error");
        assertEquals(1, s.count("otc.cache.fallback.rejected"));
        assertTrue(s.l1.get(id).isEmpty(), "but it was not cached");
        release.countDown();
        await("permit free", () -> s.origin.activeLoads() == 0);
        assertEquals("fence-bulkhead", title(s, id), "and the next read rebuilds normally");
        assertTrue(s.l1.get(id).isPresent());
    }

    @Test
    void aSaturatedDatabaseShowsTheLastKnownSeatCountInsteadOfFailingACachedRead() throws Exception {
        GroupEvent event = newEvent("seat-bulkhead");
        UUID id = event.getId();
        jdbc.update("UPDATE group_events SET seats_taken = 3 WHERE id = ?", id);
        ReadCacheTestProps props = p();
        props.maxConcurrent = 1;
        props.acquireTimeout = Duration.ofMillis(150);
        props.seatsTtl = Duration.ofMillis(100);
        ReadCacheStack s = stack(props);
        assertEquals(3, s.seats.get(id).orElseThrow());                   // the first load succeeds and is remembered
        Thread.sleep(250);                                                // the 100 ms entry has expired

        CountDownLatch occupied = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        async(() -> s.origin.withPermit(() -> {
            occupied.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return null;
        }));
        assertTrue(occupied.await(5, TimeUnit.SECONDS));
        assertEquals(3, s.seats.get(id).orElseThrow(), "the last known count, not a 503");
        assertEquals(1, s.count("otc.cache.seats.stale.served"));

        UUID neverSeen = UUID.randomUUID();
        assertThrows(CacheOriginSaturatedException.class, () -> s.seats.get(neverSeen),
                "with no last known count the refusal stands");
        release.countDown();
    }

    @Test
    void anOriginFailureReachesEveryCallerAndLeavesNothingInFlight() throws Exception {
        UUID id = newEvent("unreachable").getId();
        HikariDataSource dead = new HikariDataSource();
        dead.setJdbcUrl("jdbc:postgresql://127.0.0.1:1/none");
        dead.setUsername("x");
        dead.setPassword("x");
        dead.setConnectionTimeout(250);
        dead.setInitializationFailTimeout(-1);
        try {
            ReadCacheStack s = stack(dead, p());
            CyclicBarrier start = new CyclicBarrier(20);
            List<Future<String>> all = new ArrayList<>();
            for (int i = 0; i < 20; i++) {
                all.add(async(() -> {
                    start.await(10, TimeUnit.SECONDS);
                    return title(s, id);
                }));
            }
            int failures = 0;
            for (Future<String> f : all) {
                try {
                    f.get(20, TimeUnit.SECONDS);
                } catch (java.util.concurrent.ExecutionException e) {
                    failures++;
                }
            }
            assertEquals(20, failures, "every caller sees the failure, none is stuck");
            assertEquals(0, s.metrics.inflight(), "no rebuild is left in flight");
            assertTrue(s.count("otc.cache.rebuild.failures", "scope", "local") >= 1);
            assertTrue(s.l1.get(id).isEmpty(), "a failure is never cached");
        } finally {
            dead.close();
        }
    }

    // ---- distributed single-flight across instances ---------------------------------------------

    @Test
    void twoInstancesSharingRedisRebuildOneColdKeyWithOneOriginLoad() throws Exception {
        UUID id = newEvent("two-instances").getId();
        ReadCacheProperties props = p().build();
        ReadCacheStack s1 = stack(props, false);
        ReadCacheStack s2 = stack(props, false);                          // same namespace: they share L2, lock and fence
        CacheLabControls.Gate gate = s1.controls.arm(id);

        Future<String> first = async(() -> title(s1, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)), "instance 1 holds the lock and is paused");
        Future<String> second = async(() -> title(s2, id));
        await("instance 2 met the lock", () -> s2.count("otc.cache.lock.contention") >= 1);
        s1.controls.release(id);

        assertEquals("two-instances", first.get(10, TimeUnit.SECONDS));
        assertEquals("two-instances", second.get(10, TimeUnit.SECONDS));
        assertEquals(1, s1.originLoads() + s2.originLoads(), "exactly one origin load across both instances");
        assertEquals(0, s2.originLoads(), "the follower instance never touched PostgreSQL");
        assertEquals(1, s2.count("otc.cache.reads", "resource", "event_detail", "source", "l2"));
        assertTrue(s1.l1.get(id).isPresent() && s2.l1.get(id).isPresent(), "each instance has its own L1 entry");
        assertFalse(s1.l1 == s2.l1);
    }

    @Test
    void whenTheLockHolderStallsPastItsLeaseASuccessorRebuildsAndTheOldOwnerCannotOverwriteOrRelease() throws Exception {
        UUID id = newEvent("lease").getId();
        ReadCacheTestProps props = p();
        props.lockLease = Duration.ofMillis(400);
        props.followerWait = Duration.ofSeconds(5);
        ReadCacheProperties built = props.build();
        ReadCacheStack s1 = stack(built, false);
        ReadCacheStack s2 = stack(built, false);
        CacheLabControls.Gate gate = s1.controls.arm(id);

        Future<String> oldOwner = async(() -> title(s1, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)), "instance 1 took the lock and stalled");
        Future<String> successor = async(() -> title(s2, id));
        assertEquals("lease", successor.get(10, TimeUnit.SECONDS), "the lease expired; instance 2 rebuilt");
        assertEquals(1, s2.originLoads(), "the successor loaded PostgreSQL itself");
        long dataCreatedBy = s2.l2.get(id).orElseThrow().createdAtMillis();

        s1.controls.release(id);                                          // the old owner wakes up
        assertEquals("lease", oldOwner.get(10, TimeUnit.SECONDS));
        assertEquals(1, s1.count("otc.cache.fence.rejected", "reason", "not_owner"),
                "its population was refused: it no longer owns the lock");
        assertEquals(1, s1.count("otc.cache.lock.ownership.rejected", "where", "populate"));
        assertEquals(1, s1.count("otc.cache.lock.ownership.rejected", "where", "release"),
                "and its release deleted nothing");
        assertEquals(dataCreatedBy, s2.l2.get(id).orElseThrow().createdAtMillis(),
                "the successor's entry was not overwritten");
        assertEquals(1, s1.originLoads() + s2.originLoads() - 1, "one duplicate origin load under failure, no more");
    }

    @Test
    void aFollowerThatCannotGetTheLockInTimeFallsBackThroughTheBulkheadOnce() throws Exception {
        UUID id = newEvent("contention").getId();
        ReadCacheTestProps props = p();
        props.lockLease = Duration.ofSeconds(30);
        props.followerWait = Duration.ofMillis(250);
        ReadCacheProperties built = props.build();
        ReadCacheStack s1 = stack(built, false);
        ReadCacheStack s2 = stack(built, false);
        CacheLabControls.Gate gate = s1.controls.arm(id);
        Future<String> holder = async(() -> title(s1, id));
        assertTrue(gate.awaitReached(Duration.ofSeconds(10)));

        assertEquals("contention", title(s2, id), "the follower still answers correctly");
        assertEquals(1, s2.count("otc.cache.lock.timeout"));
        assertEquals(1, s2.count("otc.cache.fallback.origin", "reason", "lock_timeout"));
        assertEquals(1, s2.originLoads(), "bounded: one load, not a retry storm");

        s1.controls.release(id);
        assertEquals("contention", holder.get(10, TimeUnit.SECONDS));
    }
}
