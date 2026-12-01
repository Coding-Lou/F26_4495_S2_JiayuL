package com.jay.outdoor.activity.readcache;

import com.github.benmanes.caffeine.cache.Ticker;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** L1: expiry (with a fake ticker), size bound, and the version rules. */
class CaffeineEventCacheTests {

    private final AtomicLong nanos = new AtomicLong();
    private final Ticker ticker = nanos::get;

    private CaffeineEventCache cache(ReadCacheTestProps p) {
        return new CaffeineEventCache(p.build(), ticker, new SimpleMeterRegistry());
    }

    static CacheEnvelope positive(UUID id, long revision) {
        EventDetailStatic payload = new EventDetailStatic(id, new UUID(id.getMostSignificantBits(), 1L), "title-r" + revision, "d", 10,
                Instant.parse("2031-01-01T10:00:00Z"), Instant.parse("2031-01-01T14:00:00Z"),
                Instant.parse("2030-12-01T10:00:00Z"), Instant.parse("2031-01-01T09:00:00Z"),
                GroupEventStatus.OPEN, Instant.parse("2030-01-01T00:00:00Z"));
        return CacheEnvelope.positive(id, revision, 0, payload);
    }

    private void advance(Duration d) {
        nanos.addAndGet(d.toNanos());
    }

    @Test
    void aHitIsServedUntilTheTtlThenTheEntryIsGone() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        assertTrue(l1.putIfNewer(positive(id, 1)));
        assertTrue(l1.get(id).isPresent());
        advance(Duration.ofSeconds(14));
        assertTrue(l1.get(id).isPresent(), "still inside the 15 s TTL");
        advance(Duration.ofSeconds(2));
        assertTrue(l1.get(id).isEmpty(), "expired after the TTL");
    }

    @Test
    void aNegativeEntryHasItsOwnShorterTtl() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l1.putIfNewer(CacheEnvelope.negative(id, 0));
        advance(Duration.ofSeconds(2));
        assertTrue(l1.get(id).isPresent());
        advance(Duration.ofSeconds(2));
        assertTrue(l1.get(id).isEmpty(), "negative TTL is 3 s");
    }

    @Test
    void theMaximumSizeIsEnforced() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.l1MaxSize = 20;
        CaffeineEventCache l1 = cache(p);
        for (int i = 0; i < 500; i++) {
            l1.putIfNewer(positive(UUID.randomUUID(), 1));
        }
        l1.cleanUp();
        assertTrue(l1.estimatedSize() <= 20, "size was " + l1.estimatedSize());
    }

    @Test
    void theSweepWindowRotatesSoEveryResidentKeyIsEventuallyChecked() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        java.util.Set<UUID> all = new java.util.HashSet<>();
        for (int i = 0; i < 25; i++) {
            UUID id = UUID.randomUUID();
            all.add(id);
            l1.putIfNewer(positive(id, 1));
        }
        java.util.Set<UUID> seen = new java.util.HashSet<>();
        for (int sweep = 0; sweep < 3; sweep++) {
            java.util.List<UUID> window = l1.residentKeys(10);
            assertEquals(10, window.size(), "each sweep checks a full window");
            seen.addAll(window);
        }
        assertEquals(all, seen, "three windows of 10 cover all 25 keys: no key is skipped forever");
        assertEquals(25, l1.residentKeys(100).size(), "when everything fits, everything is returned");
    }

    @Test
    void aNegativeEntryRecordsNoWatermarkButARealRevisionDoes() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID unknown = UUID.randomUUID();
        UUID real = UUID.randomUUID();
        l1.putIfNewer(CacheEnvelope.negative(unknown, 0));
        l1.putIfNewer(positive(real, 4));
        assertEquals(0L, l1.watermark(unknown));
        assertEquals(4L, l1.watermark(real));
        assertFalse(l1.putIfNewer(positive(real, 3)), "an older revision is still refused by the watermark");
    }

    @Test
    void manyDistinctNegativeEntriesDoNotGrowTheCacheBeyondItsBound() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.l1MaxSize = 50;
        CaffeineEventCache l1 = cache(p);
        for (int i = 0; i < 5000; i++) {
            l1.putIfNewer(CacheEnvelope.negative(UUID.randomUUID(), 0));
        }
        l1.cleanUp();
        assertTrue(l1.estimatedSize() <= 50, "size was " + l1.estimatedSize());
    }

    @Test
    void explicitInvalidationRemovesAnOlderEntryButNeverANewerOne() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l1.putIfNewer(positive(id, 3));
        assertFalse(l1.invalidate(id, 2), "an older invalidation changes nothing");
        assertEquals(3, l1.get(id).orElseThrow().revision());
        assertTrue(l1.invalidate(id, 4));
        assertTrue(l1.get(id).isEmpty());
        assertFalse(l1.invalidate(id, 4), "a duplicate is harmless");
        assertEquals(4, l1.watermark(id));
    }

    @Test
    void aDelayedRebuildOfAnOldVersionCannotReplaceNewerStateOrPassTheWatermark() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        // reader A loaded revision 1 and is slow; revision 2 is committed and its invalidation arrives first
        l1.invalidate(id, 2);
        assertFalse(l1.putIfNewer(positive(id, 1)), "revision 1 is below the watermark");
        assertTrue(l1.get(id).isEmpty());
        assertTrue(l1.putIfNewer(positive(id, 2)));
        assertFalse(l1.putIfNewer(positive(id, 1)), "an older entry never replaces a newer one");
        assertEquals(2, l1.get(id).orElseThrow().revision());
    }

    @Test
    void aNegativeEntryCannotMaskAnEventAfterItsCreationWasInvalidated() {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        UUID id = UUID.randomUUID();
        l1.putIfNewer(CacheEnvelope.negative(id, 0));
        l1.invalidate(id, 1);                                       // the event was created
        assertTrue(l1.get(id).isEmpty());
        assertFalse(l1.putIfNewer(CacheEnvelope.negative(id, 0)), "a late 'not found' is obsolete");
    }

    @Test
    void concurrentInvalidationAndPopulationNeverLeaveAnEntryBelowTheWatermark() throws Exception {
        CaffeineEventCache l1 = cache(ReadCacheTestProps.defaults());
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int i = 1; i <= 2000; i++) {
                UUID id = UUID.randomUUID();
                CyclicBarrier barrier = new CyclicBarrier(2);
                long rev = i;
                Future<?> populate = pool.submit(() -> {
                    barrier.await();
                    return l1.putIfNewer(positive(id, rev));
                });
                Future<?> invalidate = pool.submit(() -> {
                    barrier.await();
                    return l1.invalidate(id, rev + 1);
                });
                populate.get();
                invalidate.get();
                long mark = l1.watermark(id);
                assertTrue(l1.get(id).map(e -> e.revision() >= mark).orElse(true),
                        "iteration " + i + ": an entry older than the watermark survived");
            }
        } finally {
            pool.shutdownNow();
        }
    }
}
