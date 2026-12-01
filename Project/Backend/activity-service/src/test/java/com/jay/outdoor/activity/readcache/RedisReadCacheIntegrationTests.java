package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.support.TestRedis;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * L2 against a real Redis (Testcontainers): the version-fenced population script, monotonic
 * invalidation, lock ownership and lease expiry, fence loss, TTL and jitter, and the bounded
 * failure behaviour. Nothing here mocks Redis.
 */
class RedisReadCacheIntegrationTests {

    private final List<AutoCloseable> toClose = new ArrayList<>();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final ReadCacheMetrics metrics = new ReadCacheMetrics(registry);

    @AfterEach
    void close() throws Exception {
        for (AutoCloseable c : toClose) c.close();
    }

    private RedisReadCache cache(ReadCacheTestProps p) {
        LettuceConnectionFactory f = new LettuceConnectionFactory(TestRedis.INSTANCE.getHost(),
                TestRedis.INSTANCE.getMappedPort(6379));
        f.afterPropertiesSet();
        ReadCacheProperties props = p.build();
        RedisReadCache c = new RedisReadCache(f, new CacheKeys(props), new EnvelopeCodec(metrics), metrics, props,
                new CacheLabControls());
        toClose.add(() -> {
            c.close();
            f.destroy();
        });
        return c;
    }

    private StringRedisTemplate rawRedis() {
        LettuceConnectionFactory f = new LettuceConnectionFactory(TestRedis.INSTANCE.getHost(),
                TestRedis.INSTANCE.getMappedPort(6379));
        f.afterPropertiesSet();
        toClose.add(f::destroy);
        StringRedisTemplate t = new StringRedisTemplate(f);
        t.afterPropertiesSet();
        return t;
    }

    private static CacheEnvelope env(UUID id, long revision) {
        return CaffeineEventCacheTests.positive(id, revision);
    }

    @Test
    void populateThenGetRoundTripsTheEnvelope() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        assertEquals(PopulateResult.FENCE_MISSING, l2.populate(id, env(id, 1), null),
                "no fence yet: nothing is written until it is initialised");
        assertTrue(l2.get(id).isEmpty());
        assertTrue(l2.initFence(id, 1));
        assertEquals(PopulateResult.STORED, l2.populate(id, env(id, 1), null));
        assertEquals(env(id, 1), l2.get(id).orElseThrow());
        assertEquals(1, l2.dataRevision(id).orElseThrow());
    }

    @Test
    void aPopulationOlderThanTheFenceIsRejectedAndWritesNothing() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l2.invalidate(id, 2);                                         // revision 2 was committed
        assertEquals(PopulateResult.STALE_VERSION, l2.populate(id, env(id, 1), null));
        assertTrue(l2.get(id).isEmpty(), "the obsolete payload must not be readable");
        assertEquals(2, l2.fence(id).orElseThrow(), "and the fence did not move");
    }

    @Test
    void aNewerPopulationRaisesTheFenceAndAnOlderOneIsThenRejected() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l2.initFence(id, 1);
        assertEquals(PopulateResult.STORED_ADVANCED, l2.populate(id, env(id, 3), null));
        assertEquals(3, l2.fence(id).orElseThrow());
        assertEquals(PopulateResult.STALE_VERSION, l2.populate(id, env(id, 2), null));
        assertEquals(3, l2.get(id).orElseThrow().revision());
    }

    @Test
    void invalidationsAreMonotonicDuplicateAndOutOfOrderSafe() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        assertEquals("ADVANCED", l2.invalidate(id, 3), "version 3 arrives before version 2");
        assertEquals("NOOP", l2.invalidate(id, 2), "the late version 2 changes nothing");
        assertEquals("NOOP", l2.invalidate(id, 3), "a duplicate changes nothing");
        assertEquals(3, l2.fence(id).orElseThrow());
        assertEquals("ADVANCED", l2.invalidate(id, 4));
        assertEquals(4, l2.fence(id).orElseThrow());
    }

    @Test
    void anOlderInvalidationNeverDeletesANewerEntryButANewerOneDoes() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l2.initFence(id, 5);
        l2.populate(id, env(id, 5), null);
        assertEquals("NOOP", l2.invalidate(id, 4));
        assertTrue(l2.get(id).isPresent(), "version 5 survives an invalidation for version 4");
        assertEquals("ADVANCED_REMOVED", l2.invalidate(id, 6));
        assertTrue(l2.get(id).isEmpty());
    }

    @Test
    void creatingAnEventInvalidatesAPreviousNegativeEntry() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l2.initFence(id, 0);
        assertEquals(PopulateResult.STORED, l2.populate(id, CacheEnvelope.negative(id, 0), null));
        assertTrue(l2.get(id).orElseThrow().negative());
        l2.invalidate(id, 1);                                          // the creation's outbox row
        assertTrue(l2.get(id).isEmpty(), "the 'not found' must not mask the new event");
        assertEquals(PopulateResult.STALE_VERSION, l2.populate(id, CacheEnvelope.negative(id, 0), null),
                "and a late 'not found' is refused");
    }

    @Test
    void theFenceSurvivesTheExpiryOfTheDataEntry() throws Exception {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.l2Ttl = Duration.ofMillis(300);
        p.l2Jitter = 0;
        RedisReadCache l2 = cache(p);
        UUID id = UUID.randomUUID();
        l2.invalidate(id, 2);
        l2.populate(id, env(id, 2), null);
        Thread.sleep(500);
        assertTrue(l2.get(id).isEmpty(), "the entry expired");
        assertEquals(2, l2.fence(id).orElseThrow(), "the fence has no TTL");
        assertEquals(PopulateResult.STALE_VERSION, l2.populate(id, env(id, 1), null),
                "a stale rebuild after the expiry is still refused");
    }

    @Test
    void aLostFenceNeverLetsAnOlderPayloadReplaceANewerEntry() {
        StringRedisTemplate raw = rawRedis();
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        RedisReadCache l2 = cache(p);
        UUID id = UUID.randomUUID();
        l2.invalidate(id, 3);
        l2.populate(id, env(id, 3), null);
        raw.delete(new CacheKeys(p.build()).fence(id));               // eviction or restart loses the fence
        assertEquals(PopulateResult.FENCE_MISSING, l2.populate(id, env(id, 2), null),
                "a missing fence is not proof that the candidate is current");
        l2.initFence(id, 2);                                           // re-initialised from a (stale) value
        assertEquals(PopulateResult.SUPERSEDED, l2.populate(id, env(id, 2), null),
                "the entry itself still protects against going backwards");
        assertEquals(3, l2.get(id).orElseThrow().revision());
    }

    @Test
    void revisionsAbove2Pow53AreComparedExactly() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        long big = 9_007_199_254_740_993L;                            // 2^53 + 1: a double cannot tell it from 2^53
        l2.initFence(id, big);
        assertEquals(PopulateResult.STALE_VERSION, l2.populate(id, env(id, big - 1), null));
        assertEquals(PopulateResult.STORED, l2.populate(id, env(id, big), null));
    }

    @Test
    void aLockHasOneOwnerAndOnlyTheOwnerCanReleaseIt() {
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        String owner = l2.tryLock(id).orElseThrow();
        assertTrue(l2.tryLock(id).isEmpty(), "a second caller does not get the lock");
        assertFalse(l2.unlock(id, "somebody-else"), "a wrong token releases nothing");
        assertEquals(owner, l2.lockOwner(id).orElseThrow(), "the lock is still the owner's");
        assertTrue(l2.unlock(id, owner));
        assertTrue(l2.tryLock(id).isPresent(), "released: it can be taken again");
    }

    @Test
    void anExpiredOwnerCannotReleaseTheSuccessorsLock() throws Exception {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.lockLease = Duration.ofMillis(300);
        RedisReadCache l2 = cache(p);
        UUID id = UUID.randomUUID();
        String first = l2.tryLock(id).orElseThrow();
        Thread.sleep(450);                                            // the first owner's lease expired (it is "paused")
        String second = l2.tryLock(id).orElseThrow();
        assertFalse(l2.unlock(id, first), "the old owner wakes up and must not delete the new owner's lock");
        assertEquals(second, l2.lockOwner(id).orElseThrow());
        assertTrue(l2.unlock(id, second));
    }

    @Test
    void anOwnerThatLostItsLeaseCannotPopulateEvenWithAValidRevision() throws Exception {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.lockLease = Duration.ofMillis(300);
        RedisReadCache l2 = cache(p);
        UUID id = UUID.randomUUID();
        l2.initFence(id, 1);
        String first = l2.tryLock(id).orElseThrow();
        Thread.sleep(450);
        String second = l2.tryLock(id).orElseThrow();
        assertEquals(PopulateResult.LOCK_NOT_OWNED, l2.populate(id, env(id, 1), first));
        assertTrue(l2.get(id).isEmpty(), "nothing was written by the former owner");
        assertEquals(PopulateResult.STORED, l2.populate(id, env(id, 1), second));
    }

    @Test
    void thePositiveTtlIsJitteredWithinTheConfiguredBounds() {
        assertEquals(144_000, RedisReadCache.jitteredTtlMillis(Duration.ofSeconds(180), 0.2, 0.0));
        assertEquals(216_000, RedisReadCache.jitteredTtlMillis(Duration.ofSeconds(180), 0.2, 1.0));
        assertEquals(180_000, RedisReadCache.jitteredTtlMillis(Duration.ofSeconds(180), 0.2, 0.5));
        RedisReadCache l2 = cache(ReadCacheTestProps.defaults());
        StringRedisTemplate raw = rawRedis();
        String dataKey = new CacheKeys(ReadCacheTestProps.defaults().build()).data(UUID.randomUUID());
        assertTrue(dataKey.contains("{"), "hash tag present");
        // Real PTTL of stored entries, 40 samples: all within 180 s plus or minus 20 %.
        long min = Long.MAX_VALUE;
        long max = 0;
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        RedisReadCache sampler = cache(p);
        CacheKeys keys = new CacheKeys(p.build());
        for (int i = 0; i < 40; i++) {
            UUID id = UUID.randomUUID();
            sampler.initFence(id, 1);
            sampler.populate(id, env(id, 1), null);
            Long ttl = raw.getExpire(keys.data(id), java.util.concurrent.TimeUnit.MILLISECONDS);
            min = Math.min(min, ttl);
            max = Math.max(max, ttl);
        }
        assertTrue(min >= 143_000 && max <= 216_000, "PTTL range was " + min + ".." + max);
        assertTrue(max - min > 5_000, "jitter should spread the expiry times (spread " + (max - min) + " ms)");
    }

    @Test
    void aNegativeEntryUsesTheShortNegativeTtl() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.l2Jitter = 0;
        RedisReadCache l2 = cache(p);
        StringRedisTemplate raw = rawRedis();
        UUID id = UUID.randomUUID();
        l2.initFence(id, 0);
        l2.populate(id, CacheEnvelope.negative(id, 0), null);
        Long ttl = raw.getExpire(new CacheKeys(p.build()).data(id), java.util.concurrent.TimeUnit.MILLISECONDS);
        assertTrue(ttl > 0 && ttl <= 10_000, "negative TTL was " + ttl);
    }

    @Test
    void aZeroFenceOfAnUnknownEventExpiresButARealFenceIsPermanent() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        RedisReadCache l2 = cache(p);
        StringRedisTemplate raw = rawRedis();
        CacheKeys k = new CacheKeys(p.build());
        UUID unknown = UUID.randomUUID();
        UUID real = UUID.randomUUID();

        l2.initFence(unknown, 0);
        l2.initFence(real, 3);

        Long zeroTtl = raw.getExpire(k.fence(unknown), java.util.concurrent.TimeUnit.MILLISECONDS);
        assertTrue(zeroTtl > 0 && zeroTtl <= 30_000, "a zero fence must expire (unbounded growth from unknown ids): " + zeroTtl);
        assertEquals(-1L, raw.getExpire(k.fence(real), java.util.concurrent.TimeUnit.MILLISECONDS),
                "a real revision fence never expires");
    }

    @Test
    void creatingTheEventTurnsAnExpiringZeroFenceIntoAPermanentOne() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        RedisReadCache l2 = cache(p);
        StringRedisTemplate raw = rawRedis();
        CacheKeys k = new CacheKeys(p.build());
        UUID id = UUID.randomUUID();
        l2.initFence(id, 0);
        l2.invalidate(id, 1);                                          // the creation's outbox row
        assertEquals(1L, l2.fence(id).orElseThrow());
        assertEquals(-1L, raw.getExpire(k.fence(id), java.util.concurrent.TimeUnit.MILLISECONDS));
    }

    @Test
    void anExpiredZeroFenceIsRecoveredNotTrusted() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        RedisReadCache l2 = cache(p);
        UUID id = UUID.randomUUID();
        // The zero fence expired: a population is refused until the fence is re-initialised.
        assertEquals(PopulateResult.FENCE_MISSING, l2.populate(id, CacheEnvelope.negative(id, 0), null));
    }

    @Test
    void readCacheKeysAreDisjointFromTheAdmissionKeys() {
        CacheKeys keys = new CacheKeys(ReadCacheTestProps.defaults().build());
        UUID id = UUID.randomUUID();
        for (String k : List.of(keys.data(id), keys.fence(id), keys.lock(id), keys.channel())) {
            assertTrue(k.startsWith("otc:read-cache:"), k);
            assertFalse(k.startsWith("groupevent:"), k);
        }
    }

    @Test
    void anUnreachableRedisFailsFastAndTheCircuitOpensAfterRepeatedFailures() {
        LettuceConnectionFactory dead = new LettuceConnectionFactory("127.0.0.1", 1);
        dead.afterPropertiesSet();
        toClose.add(dead::destroy);
        ReadCacheProperties props = ReadCacheTestProps.defaults().build();
        RedisReadCache l2 = new RedisReadCache(dead, new CacheKeys(props), new EnvelopeCodec(metrics), metrics, props,
                new CacheLabControls());
        toClose.add(l2::close);
        UUID id = UUID.randomUUID();
        for (int i = 0; i < 3; i++) {
            assertThrows(CacheRedisUnavailableException.class, () -> l2.get(id));
        }
        assertTrue(l2.circuitOpen(), "three consecutive failures open the circuit");
        long start = System.nanoTime();
        assertThrows(CacheRedisUnavailableException.class, () -> l2.get(id));
        assertTrue(Duration.ofNanos(System.nanoTime() - start).toMillis() < 50,
                "an open circuit answers immediately instead of waiting for a timeout");
        assertTrue(registry.find("otc.cache.redis.errors").tag("op", "circuit_open").counter().count() >= 1);
    }

    @Test
    void theSimulatedLabFaultMakesEveryCallFailAndEndsWhenCleared() {
        LettuceConnectionFactory f = new LettuceConnectionFactory(TestRedis.INSTANCE.getHost(), TestRedis.INSTANCE.getMappedPort(6379));
        f.afterPropertiesSet();
        toClose.add(f::destroy);
        ReadCacheProperties props = ReadCacheTestProps.defaults().build();
        CacheLabControls controls = new CacheLabControls();
        RedisReadCache l2 = new RedisReadCache(f, new CacheKeys(props), new EnvelopeCodec(metrics), metrics, props, controls);
        toClose.add(l2::close);
        UUID id = UUID.randomUUID();
        assertEquals(Optional.empty(), l2.get(id));
        controls.failRedisReads(Duration.ofSeconds(30));
        assertThrows(CacheRedisUnavailableException.class, () -> l2.get(id));
        controls.clearRedisFault();
        l2.resetCircuit();
        assertEquals(Optional.empty(), l2.get(id));
    }
}
