package com.jay.outdoor.activity.readcache;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.binder.cache.CaffeineCacheMetrics;
import org.springframework.stereotype.Component;

import java.util.OptionalInt;
import java.util.UUID;

/**
 * The seat count of an event ({@code registeredCount}), cached separately from the event metadata
 * because it changes on every registration. Local to the JVM, a very short TTL
 * ({@code seats.ttl}, default 1 s), no Redis, no revision and no fence: its freshness bound is the
 * TTL alone, on top of the roughly one second the persisted counter already lags behind admission.
 * Caffeine's atomic {@code get(key, loader)} coalesces concurrent loads of one key.
 *
 * <p>It is only ever displayed. It is never used to admit, refuse, compensate or cancel anything:
 * those decisions use the Redis admission counter and PostgreSQL's guarded UPDATEs.
 */
@Component
public class SeatCountCache {

    /** How long the last known count may be shown when the database bulkhead refuses a fresh load. */
    static final java.time.Duration STALE_WHILE_SATURATED = java.time.Duration.ofSeconds(60);

    private final Cache<UUID, Integer> cache;
    /** Last good count per event, used ONLY when the origin bulkhead refuses a load (display only). */
    private final Cache<UUID, Integer> lastKnown;
    private final EventOriginLoader origin;
    private final CacheLabControls controls;
    private final io.micrometer.core.instrument.Counter staleServed;

    public SeatCountCache(ReadCacheProperties properties, EventOriginLoader origin,
                          CacheLabControls controls, MeterRegistry registry) {
        this.origin = origin;
        this.controls = controls;
        this.cache = Caffeine.newBuilder()
                .maximumSize(properties.seats().maxSize())
                .expireAfterWrite(properties.seats().ttl())
                .recordStats()
                .build();
        this.lastKnown = Caffeine.newBuilder()
                .maximumSize(properties.seats().maxSize())
                .expireAfterWrite(STALE_WHILE_SATURATED)
                .build();
        this.staleServed = registry.counter("otc.cache.seats.stale.served");
        CaffeineCacheMetrics.monitor(registry, cache, "otc_event_seats_l1");
    }

    /** Empty when the event does not exist. */
    public OptionalInt get(UUID id) {
        if (controls.strategy() == CacheLabControls.Strategy.UNCACHED) {
            return origin.loadSeats(id);
        }
        Integer value;
        try {
            value = cache.get(id, k -> {
                OptionalInt loaded = origin.loadSeats(k);
                if (loaded.isPresent()) {
                    lastKnown.put(k, loaded.getAsInt());
                }
                return loaded.isPresent() ? loaded.getAsInt() : null;   // an absent event is not cached
            });
        } catch (CacheOriginSaturatedException e) {
            // Every database permit is busy (for example a flood of random ids). The event metadata may already
            // be cached, so the read must not turn into a 503 only for the seat number: show the last known
            // count for up to a minute. Without one, the refusal stands.
            Integer last = lastKnown.getIfPresent(id);
            if (last == null) {
                throw e;
            }
            staleServed.increment();
            return OptionalInt.of(last);
        }
        return value == null ? OptionalInt.empty() : OptionalInt.of(value);
    }

    public void evict(UUID id) {
        cache.invalidate(id);
    }
}
