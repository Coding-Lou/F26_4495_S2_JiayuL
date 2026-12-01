package com.jay.outdoor.activity.readcache;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.github.benmanes.caffeine.cache.Expiry;
import com.github.benmanes.caffeine.cache.Ticker;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.cache.CaffeineCacheMetrics;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * L1: Caffeine, one per JVM. Bounded by size and by time (a positive entry lives
 * {@code l1.ttl}, a negative one {@code l1.negative-ttl}).
 *
 * <p><b>Version-aware.</b> Next to the entries it keeps a watermark per event: the highest revision
 * this JVM has seen, from an invalidation or from a population. Both mutating operations run inside
 * the per-key atomic {@code compute} of the entry map, so they are totally ordered per key:
 * <ul>
 *   <li>{@link #putIfNewer} refuses an entry older than the watermark (a rebuild that started before
 *       an invalidation and finished after it) or older than the entry already present;</li>
 *   <li>{@link #invalidate} raises the watermark first, then removes an entry older than it.
 *       A duplicate or older invalidation changes nothing and can never remove a newer entry.</li>
 * </ul>
 * The watermark is remembered for {@code l1.watermark-retention} (default 10 min), which must exceed
 * the longest possible rebuild (a few seconds). After it, an entry's protection is the TTL alone.
 */
@Component
public class CaffeineEventCache {

    private final Cache<UUID, CacheEnvelope> entries;
    private final Cache<UUID, Long> watermarks;
    private final java.util.concurrent.atomic.AtomicLong listEpoch = new java.util.concurrent.atomic.AtomicLong();

    @Autowired
    public CaffeineEventCache(ReadCacheProperties properties, MeterRegistry registry) {
        this(properties, Ticker.systemTicker(), registry);
    }

    /** With an explicit ticker (tests drive expiry with a fake clock). */
    public CaffeineEventCache(ReadCacheProperties properties, Ticker ticker, MeterRegistry registry) {
        ReadCacheProperties.L1 l1 = properties.l1();
        long positive = l1.ttl().toNanos();
        long negative = l1.negativeTtl().toNanos();
        this.entries = Caffeine.newBuilder()
                .maximumSize(l1.maxSize())
                .ticker(ticker)
                .recordStats()
                .expireAfter(new Expiry<UUID, CacheEnvelope>() {
                    @Override
                    public long expireAfterCreate(UUID key, CacheEnvelope value, long now) {
                        return value.negative() ? negative : positive;
                    }

                    @Override
                    public long expireAfterUpdate(UUID key, CacheEnvelope value, long now, long current) {
                        return value.negative() ? negative : positive;
                    }

                    @Override
                    public long expireAfterRead(UUID key, CacheEnvelope value, long now, long current) {
                        return current;
                    }
                })
                .build();
        this.watermarks = Caffeine.newBuilder()
                .maximumSize(l1.watermarkMaxSize())
                .expireAfterWrite(l1.watermarkRetention())
                .ticker(ticker)
                .build();
        CaffeineCacheMetrics.monitor(registry, entries, "otc_event_detail_l1");
    }

    public Optional<CacheEnvelope> get(UUID id) {
        return Optional.ofNullable(entries.getIfPresent(id));
    }

    /**
     * Stores {@code envelope} unless it is obsolete. Returns whether it was stored.
     */
    public boolean putIfNewer(CacheEnvelope envelope) {
        UUID id = UUID.fromString(envelope.key());
        boolean[] stored = {false};
        entries.asMap().compute(id, (k, old) -> {
            Long known = watermarks.getIfPresent(id);               // read ONCE: the entry may expire between two reads
            long mark = known == null ? 0L : known;
            if (envelope.revision() < mark) {
                return old;                               // obsolete rebuild result: dropped
            }
            if (old != null && old.revision() > envelope.revision()) {
                return old;                               // never go backwards
            }
            if (envelope.revision() >= 1) {
                // Revision 0 is a negative entry ("no such event"): it carries no information worth a watermark,
                // and a flood of unknown ids must not evict the watermarks of real events.
                watermarks.put(id, Math.max(mark, envelope.revision()));
            }
            stored[0] = true;
            return envelope;
        });
        return stored[0];
    }

    /**
     * Applies a committed revision: raises the watermark, removes an entry older than it.
     * Returns whether an entry was removed.
     */
    public boolean invalidate(UUID id, long revision) {
        listEpoch.incrementAndGet();          // any event change makes every cached list page obsolete
        boolean[] removed = {false};
        entries.asMap().compute(id, (k, old) -> {
            Long mark = watermarks.getIfPresent(id);
            if (mark == null || revision > mark) {
                watermarks.put(id, revision);
            }
            if (old != null && old.revision() < revision) {
                removed[0] = true;
                return null;
            }
            return old;
        });
        return removed[0];
    }

    /**
     * Counts the invalidations this JVM has applied (any event, duplicates included). The list cache
     * stores the epoch it was built under and treats an entry of an older epoch as absent.
     */
    public long listEpoch() {
        return listEpoch.get();
    }

    /** Drops one entry without touching the watermark (cold-cache experiments). */
    public void evict(UUID id) {
        entries.invalidate(id);
    }

    public void clear() {
        entries.invalidateAll();
    }

    public long watermark(UUID id) {
        Long mark = watermarks.getIfPresent(id);
        return mark == null ? 0L : mark;
    }

    /**
     * Up to {@code max} resident keys for the anti-entropy sweep. When more than {@code max} entries are
     * resident the window ROTATES between calls, so every resident key is checked within
     * ceil(size / max) sweeps instead of the same first {@code max} keys being checked forever.
     */
    public List<UUID> residentKeys(int max) {
        List<UUID> all = new ArrayList<>(entries.asMap().keySet());
        if (all.size() <= max) {
            return all;
        }
        int start = (int) Math.floorMod(sweepCursor.getAndAdd(max), (long) all.size());
        List<UUID> window = new ArrayList<>(max);
        for (int i = 0; i < max; i++) {
            window.add(all.get((start + i) % all.size()));
        }
        return window;
    }

    private final java.util.concurrent.atomic.AtomicLong sweepCursor = new java.util.concurrent.atomic.AtomicLong();

    public long estimatedSize() {
        return entries.estimatedSize();
    }

    /** Forces pending maintenance (size eviction, expiry), for tests. */
    public void cleanUp() {
        entries.cleanUp();
    }
}
