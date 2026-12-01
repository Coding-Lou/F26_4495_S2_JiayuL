package com.jay.outdoor.activity.readcache;

import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * L0: memoization of one resource read for the duration of ONE HTTP request.
 *
 * <p>State lives in the Spring request attributes, so its lifetime is exactly the request's and the
 * container (not this class) drops it: there is no ThreadLocal of ours that could leak across the
 * reused server threads. It is never shared between requests, so one user's request-local values can
 * never be seen by another. At most {@value #MAX_ENTRIES} entries per request. Values must be
 * immutable. A loader exception is propagated and NOT remembered, so an error never poisons the rest
 * of the request; an absent result (a negative answer) IS remembered. Outside a request (a
 * scheduler thread, a plain unit test) there is no memoization: the loader just runs.
 *
 * <p>Honest scope: the event detail endpoint reads one event once per request, so in production L0
 * rarely hits; it exists for request compositions that read the same resource twice, and is
 * demonstrated in focused tests ({@code RequestScopedCacheTests}) rather than by an artificial second read.
 */
@Component
public class RequestScopedCache {

    static final String ATTRIBUTE = "otc.read-cache.l0";
    static final int MAX_ENTRIES = 64;
    private static final Object ABSENT = new Object();

    /** Typed key: resource kind and identity. */
    public record Key(String resource, String id) {
    }

    private final ReadCacheMetrics metrics;

    public RequestScopedCache(ReadCacheMetrics metrics) {
        this.metrics = metrics;
    }

    /** The memoized value of {@code key}, loading it once per request. May return null (absent). */
    @SuppressWarnings("unchecked")
    public <T> T memoize(Key key, Supplier<T> loader) {
        RequestAttributes attributes = RequestContextHolder.getRequestAttributes();
        if (attributes == null) {
            return loader.get();
        }
        Map<Key, Object> map = (Map<Key, Object>) attributes.getAttribute(ATTRIBUTE, RequestAttributes.SCOPE_REQUEST);
        if (map == null) {
            map = new ConcurrentHashMap<>();
            attributes.setAttribute(ATTRIBUTE, map, RequestAttributes.SCOPE_REQUEST);
            Map<Key, Object> created = map;
            attributes.registerDestructionCallback(ATTRIBUTE, created::clear, RequestAttributes.SCOPE_REQUEST);
        }
        Object hit = map.get(key);
        if (hit != null) {
            metrics.request("l0", "hit");
            return hit == ABSENT ? null : (T) hit;
        }
        metrics.request("l0", "miss");
        T loaded = loader.get();               // an exception leaves the map untouched
        if (map.size() < MAX_ENTRIES) {
            map.put(key, loaded == null ? ABSENT : loaded);
        }
        return loaded;
    }
}
