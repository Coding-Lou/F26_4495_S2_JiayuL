package com.jay.outdoor.activity.readcache;

import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;

/**
 * The four-layer read path of one event's cacheable metadata:
 *
 * <pre>
 *   L0 request scope  ->  L1 Caffeine  ->  L2 Redis  ->  L3 PostgreSQL (authoritative)
 * </pre>
 *
 * Read flow (see docs/MULTI_LAYER_CACHE_DESIGN.md for the diagrams):
 * <ol>
 *   <li>L0, then L1: a hit ends the read.</li>
 *   <li>On an L1 miss the caller joins the LOCAL single-flight of the key: one leader per JVM.</li>
 *   <li>The leader reads L2. A hit fills L1 and ends the rebuild.</li>
 *   <li>On an L2 miss it takes the DISTRIBUTED lock ({@code SET NX PX}, ownership token). A caller
 *       that does not get it waits (bounded, jittered) for the holder's entry to appear in L2.</li>
 *   <li>The lock holder double-checks L2, loads PostgreSQL (payload and revision in one statement),
 *       and populates L2 through the version-fenced Lua script.</li>
 *   <li>L1 is filled only when L2 accepted the population (or Redis is unavailable) AND the L1
 *       watermark allows it. A population rejected as stale is never put in L1; the rebuild is
 *       repeated up to {@code origin.max-attempts} times, then the (correct-at-read-time) value is
 *       returned without being cached.</li>
 * </ol>
 *
 * Redis failures never fail the read: the caller falls back to the PostgreSQL origin through the
 * bulkhead of {@link EventOriginLoader}. Nothing here is used to admit, refuse or compensate a
 * registration.
 */
@Component
public class EventDetailCache {

    private static final Logger log = LoggerFactory.getLogger(EventDetailCache.class);

    /** What a read resolved to, and which layer finally served it (for metrics only). */
    record Resolved(CacheEnvelope envelope, String source) {
    }

    /** Result of one rebuild attempt. {@code populate} is null when Redis was unavailable. */
    record Rebuilt(CacheEnvelope envelope, PopulateResult populate, String source) {
    }

    private final CaffeineEventCache l1;
    private final RedisReadCache l2;
    private final EventOriginLoader origin;
    private final RequestScopedCache l0;
    private final CacheLabControls controls;
    private final ReadCacheProperties properties;
    private final ReadCacheMetrics metrics;
    private final LocalSingleFlight<UUID, Resolved> flights;

    public EventDetailCache(
            CaffeineEventCache l1,
            RedisReadCache l2,
            EventOriginLoader origin,
            RequestScopedCache l0,
            CacheLabControls controls,
            ReadCacheProperties properties,
            ReadCacheMetrics metrics
    ) {
        this.l1 = l1;
        this.l2 = l2;
        this.origin = origin;
        this.l0 = l0;
        this.controls = controls;
        this.properties = properties;
        this.metrics = metrics;
        this.flights = new LocalSingleFlight<>(metrics);
    }

    /** The cacheable metadata of the event, or empty when it does not exist. */
    public Optional<EventDetailStatic> get(UUID id) {
        Timer.Sample sample = metrics.startRead();
        CacheLabControls.Strategy mode = controls.strategy();
        Resolved resolved;
        if (mode == CacheLabControls.Strategy.UNCACHED) {
            resolved = new Resolved(origin.loadDetail(id), "origin");
            metrics.read("origin");
        } else {
            boolean[] loaded = {false};
            resolved = l0.memoize(new RequestScopedCache.Key(CacheEnvelope.EVENT_DETAIL, id.toString()), () -> {
                loaded[0] = true;
                return resolveThroughLayers(id, mode);
            });
            if (!loaded[0]) {
                metrics.read("l0");
                resolved = new Resolved(resolved.envelope(), "l0");
            }
        }
        metrics.stopRead(sample, resolved.source());
        CacheEnvelope envelope = resolved.envelope();
        return envelope.negative() ? Optional.empty() : Optional.of(envelope.payload());
    }

    // ---- L1 and local single-flight ------------------------------------------------------------

    private Resolved resolveThroughLayers(UUID id, CacheLabControls.Strategy mode) {
        Optional<CacheEnvelope> hit = l1.get(id);
        if (hit.isPresent()) {
            metrics.request("l1", "hit");
            if (hit.get().negative()) {
                metrics.negativeHit("l1");
            }
            metrics.read("l1");
            return new Resolved(hit.get(), "l1");
        }
        metrics.request("l1", "miss");

        if (mode == CacheLabControls.Strategy.UNCOALESCED) {
            return rebuild(id, mode);
        }
        try {
            LocalSingleFlight.Flight<Resolved> flight =
                    flights.execute(id, properties.origin().localFollowerWait(), () -> rebuildUnlessL1Filled(id, mode));
            if (flight.role() == LocalSingleFlight.Role.FOLLOWER) {
                metrics.read("coalesced");
                return new Resolved(flight.value().envelope(), "coalesced");
            }
            return flight.value();
        } catch (RebuildWaitTimeoutException e) {
            // The leader is slow. Give up waiting (its work continues for the others) and read the
            // origin once, through the bulkhead.
            metrics.fallbackOrigin("local_wait_timeout");
            CacheEnvelope envelope = origin.loadDetail(id);
            metrics.read("origin");
            return new Resolved(envelope, "origin");
        }
    }

    /**
     * The leader's loader. A caller can miss L1, be descheduled while an earlier leader finishes,
     * fills L1 and leaves the in-flight map, and then become a new leader of its own. Re-checking L1
     * here closes that window, so a burst of cold reads costs one rebuild even when Redis is down.
     */
    private Resolved rebuildUnlessL1Filled(UUID id, CacheLabControls.Strategy mode) {
        Optional<CacheEnvelope> late = l1.get(id);
        if (late.isPresent()) {
            metrics.read("l1");
            return new Resolved(late.get(), "l1");
        }
        return rebuild(id, mode);
    }

    // ---- L2, distributed single-flight, L3 -----------------------------------------------------

    private Resolved rebuild(UUID id, CacheLabControls.Strategy mode) {
        int maxAttempts = Math.max(1, properties.origin().maxAttempts());
        for (int attempt = 1; ; attempt++) {
            boolean redisUp = true;
            Optional<CacheEnvelope> l2Hit = Optional.empty();
            try {
                l2Hit = l2.get(id);
                metrics.request("l2", l2Hit.isPresent() ? "hit" : "miss");
                if (l2Hit.isPresent() && l2Hit.get().negative()) {
                    metrics.negativeHit("l2");
                }
            } catch (CacheRedisUnavailableException e) {
                redisUp = false;
                metrics.request("l2", "error");
            }
            if (l2Hit.isPresent()) {
                l1.putIfNewer(l2Hit.get());
                metrics.read("l2");
                return new Resolved(l2Hit.get(), "l2");
            }

            Rebuilt rebuilt;
            if (!redisUp) {
                metrics.fallbackOrigin("redis_unavailable");
                rebuilt = loadAndPopulate(id, false, null);
            } else if (mode == CacheLabControls.Strategy.FULL) {
                rebuilt = rebuildWithDistributedLock(id);
            } else {
                rebuilt = loadAndPopulate(id, true, null);
            }

            PopulateResult populate = rebuilt.populate();
            if (populate == null || populate.stored() || "l2".equals(rebuilt.source())) {
                l1.putIfNewer(rebuilt.envelope());          // L1 applies its own watermark rules
                metrics.read(rebuilt.source());
                return new Resolved(rebuilt.envelope(), rebuilt.source());
            }
            // Redis refused the population (stale, superseded, lock lost): L1 is NOT filled.
            if (populate == PopulateResult.FENCE_MISSING) {
                // The fence could not be recovered (the bulkhead refused its query): retrying would only add load.
                metrics.read("origin");
                return new Resolved(rebuilt.envelope(), "origin");
            }
            if (attempt >= maxAttempts) {
                metrics.read("origin");
                return new Resolved(rebuilt.envelope(), "origin");
            }
        }
    }

    /** One origin load and a fenced population attempt. {@code lockToken} null = no ownership check. */
    private Rebuilt loadAndPopulate(UUID id, boolean redisUp, String lockToken) {
        CacheEnvelope envelope = origin.loadDetail(id);
        controls.beforePopulate(id, envelope.revision());
        if (!redisUp) {
            return new Rebuilt(envelope, null, "origin");
        }
        try {
            return new Rebuilt(envelope, populateWithFenceRecovery(id, envelope, lockToken), "origin");
        } catch (CacheRedisUnavailableException e) {
            return new Rebuilt(envelope, null, "origin");
        } catch (CacheOriginSaturatedException e) {
            // The fence-recovery query was refused by the bulkhead. The envelope itself was loaded correctly
            // and must still be returned: it is simply not cached (no population, so no L1 fill either).
            // (the bulkhead has already counted its refusal)
            return new Rebuilt(envelope, PopulateResult.FENCE_MISSING, "origin");
        }
    }

    private Rebuilt rebuildWithDistributedLock(UUID id) {
        Optional<String> token;
        try {
            token = l2.tryLock(id);
        } catch (CacheRedisUnavailableException e) {
            metrics.fallbackOrigin("redis_unavailable");
            return loadAndPopulate(id, false, null);
        }

        if (token.isEmpty()) {
            metrics.lockContention();
            metrics.follower("distributed");
            long start = System.nanoTime();
            long deadline = start + properties.lock().followerWait().toNanos();
            while (true) {
                sleepJitter();
                try {
                    Optional<CacheEnvelope> hit = l2.get(id);
                    if (hit.isPresent()) {
                        recordWait(start);
                        return new Rebuilt(hit.get(), PopulateResult.STORED, "l2");
                    }
                    token = l2.tryLock(id);               // the holder may have finished or died
                    if (token.isPresent()) {
                        recordWait(start);
                        break;
                    }
                } catch (CacheRedisUnavailableException e) {
                    metrics.fallbackOrigin("redis_unavailable");
                    return loadAndPopulate(id, false, null);
                }
                if (System.nanoTime() >= deadline || Thread.currentThread().isInterrupted()) {
                    recordWait(start);
                    metrics.lockTimeout();
                    metrics.fallbackOrigin("lock_timeout");
                    return loadAndPopulate(id, true, null);       // bounded by the bulkhead
                }
            }
        }

        // This caller holds the lock: it is the distributed leader.
        String ownership = token.get();
        metrics.lockAcquired();
        metrics.leader("distributed");
        long start = System.nanoTime();
        try {
            Optional<CacheEnvelope> again = l2.get(id);         // double check under the lock
            if (again.isPresent()) {
                return new Rebuilt(again.get(), PopulateResult.STORED, "l2");
            }
            return loadAndPopulate(id, true, ownership);
        } catch (CacheRedisUnavailableException e) {
            metrics.fallbackOrigin("redis_unavailable");
            return loadAndPopulate(id, false, null);
        } catch (RuntimeException e) {
            metrics.rebuildFailure("distributed");
            throw e;
        } finally {
            release(id, ownership);
            metrics.rebuildDuration("distributed", Duration.ofNanos(System.nanoTime() - start));
        }
    }

    /**
     * Fenced population. When the fence is missing (Redis restart or eviction) it is re-initialised
     * from the database revision and the population is retried once: a missing fence is never taken
     * as proof that the candidate is current.
     */
    private PopulateResult populateWithFenceRecovery(UUID id, CacheEnvelope envelope, String lockToken) {
        PopulateResult result = l2.populate(id, envelope, lockToken);
        if (result == PopulateResult.FENCE_MISSING) {
            metrics.fenceRecovery();
            long current = origin.loadRevision(id).orElse(0L);
            l2.initFence(id, current);
            result = l2.populate(id, envelope, lockToken);
        }
        switch (result) {
            case STORED -> metrics.fenceAccepted();
            case STORED_ADVANCED -> {
                metrics.fenceAccepted();
                metrics.fenceAdvanced();
            }
            case STALE_VERSION -> metrics.fenceRejected("stale_version");
            case SUPERSEDED -> metrics.fenceRejected("superseded");
            case LOCK_NOT_OWNED -> {
                metrics.fenceRejected("not_owner");
                metrics.ownershipRejected("populate");
            }
            case FENCE_MISSING -> metrics.fenceRejected("fence_missing");
        }
        return result;
    }

    private void release(UUID id, String token) {
        try {
            if (!l2.unlock(id, token)) {
                metrics.ownershipRejected("release");        // the lease expired and someone else owns it
            }
        } catch (CacheRedisUnavailableException e) {
            log.debug("Could not release the read-cache lock of {} (lease will expire)", id);
        }
    }

    private void recordWait(long startNanos) {
        metrics.lockWait(Duration.ofNanos(System.nanoTime() - startNanos));
        metrics.rebuildWait("distributed", Duration.ofNanos(System.nanoTime() - startNanos));
    }

    private void sleepJitter() {
        long min = properties.lock().pollMin().toMillis();
        long max = Math.max(min + 1, properties.lock().pollMax().toMillis());
        try {
            Thread.sleep(ThreadLocalRandom.current().nextLong(min, max));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
