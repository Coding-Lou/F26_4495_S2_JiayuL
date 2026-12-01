package com.jay.outdoor.activity.readcache;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;
import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.service.EventScope;
import com.jay.outdoor.activity.service.ReadQueries;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import io.micrometer.core.instrument.binder.cache.CaffeineCacheMetrics;
import org.springframework.stereotype.Component;

import java.util.function.Supplier;

/**
 * P1: a bounded, short-lived, JVM-local cache of event LIST pages.
 *
 * <ul>
 *   <li><b>Key</b>: the normalized query {@code (scope, status filter, page, size)}. Only pages up to
 *       {@code list.max-page} are cached, and the cache holds at most {@code list.max-size} keys, so
 *       arbitrary pagination and filter combinations cannot grow it (LRU/size eviction).</li>
 *   <li><b>Invalidation without scanning</b>: every entry remembers the {@link CaffeineEventCache#listEpoch()}
 *       it was built under. Any event invalidation applied in this JVM (outbox relay, pub/sub or the
 *       anti-entropy sweep) bumps the epoch, so every cached page becomes obsolete at once. Event
 *       creation and cancellation therefore appear after the same invalidation path as the detail.
 *       There is no {@code KEYS}/{@code SCAN}.</li>
 *   <li><b>No stale population</b>: a page loaded while the epoch moved is returned to its callers
 *       but not stored.</li>
 *   <li><b>Single-flight</b>: concurrent identical misses share one database query (scope
 *       {@code local_list}).</li>
 *   <li><b>Freshness</b>: a page is at most {@code list.ttl} (5 s) old even if no invalidation
 *       arrives; it also carries {@code registeredCount} and depends on "now" (the upcoming scope),
 *       which is why the TTL is short. It is a discovery view, never an admission input.</li>
 * </ul>
 * There is no Redis layer for lists: with a 5 s TTL the database sees at most one query per key per
 * instance per 5 s, and a shared layer would need its own generation counter.
 */
@Component
public class EventListCache {

    private record Key(EventScope scope, GroupEventStatus status, int page, int size) {
    }

    private record Entry(long epoch, PageResponse<GroupEventSummary> page) {
    }

    private final Cache<Key, Entry> cache;
    private final CaffeineEventCache events;
    private final LocalSingleFlight<Key, Entry> flights;
    private final ReadCacheProperties properties;
    private final ReadCacheMetrics metrics;
    private final CacheLabControls controls;

    public EventListCache(ReadCacheProperties properties, CaffeineEventCache events, ReadCacheMetrics metrics,
                          CacheLabControls controls, MeterRegistry registry) {
        this.properties = properties;
        this.events = events;
        this.metrics = metrics;
        this.controls = controls;
        this.cache = Caffeine.newBuilder()
                .maximumSize(properties.list().maxSize())
                .expireAfterWrite(properties.list().ttl())
                .recordStats()
                .build();
        this.flights = new LocalSingleFlight<>(metrics, "local_list");
        CaffeineCacheMetrics.monitor(registry, cache, "otc_event_list_l1");
    }

    public PageResponse<GroupEventSummary> get(ReadQueries.EventList query,
                                               Supplier<PageResponse<GroupEventSummary>> loader) {
        if (controls.strategy() == CacheLabControls.Strategy.UNCACHED || query.page() > properties.list().maxPage()) {
            return load(loader);
        }
        Key key = new Key(query.scope(), query.status(), query.page(), query.size());
        long epoch = events.listEpoch();
        Entry hit = cache.getIfPresent(key);
        if (hit != null && hit.epoch() == epoch) {
            metrics.listRequest("hit");
            return hit.page();
        }
        metrics.listRequest("miss");
        try {
            return flights.execute(key, properties.origin().localFollowerWait(), () -> {
                long builtUnder = events.listEpoch();
                Entry loaded = new Entry(builtUnder, load(loader));
                if (events.listEpoch() == builtUnder) {      // no invalidation arrived while loading
                    cache.put(key, loaded);
                }
                return loaded;
            }).value().page();
        } catch (RebuildWaitTimeoutException e) {
            return load(loader);
        }
    }

    private PageResponse<GroupEventSummary> load(Supplier<PageResponse<GroupEventSummary>> loader) {
        Timer.Sample sample = metrics.originStart(ReadCacheMetrics.RESOURCE_LIST);
        try {
            return loader.get();
        } finally {
            metrics.originStop(sample, ReadCacheMetrics.RESOURCE_LIST);
        }
    }

    public long size() {
        return cache.estimatedSize();
    }

    public void clear() {
        cache.invalidateAll();
    }
}
