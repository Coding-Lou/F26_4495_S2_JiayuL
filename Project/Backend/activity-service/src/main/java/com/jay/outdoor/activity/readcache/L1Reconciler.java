package com.jay.outdoor.activity.readcache;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Anti-entropy for L1. Every few seconds one MGET reads the Redis fences of the events resident in
 * this JVM's Caffeine; an entry older than its fence is removed. A lost or late pub/sub message (or
 * a JVM that was disconnected) therefore heals within {@code reconcile.interval-ms} instead of
 * waiting for the L1 TTL. It needs Redis: while Redis is unavailable the L1 TTL is the bound.
 */
@ConditionalOnProperty(prefix = "activity.read-cache", name = "enabled", havingValue = "true", matchIfMissing = true)
@Component
public class L1Reconciler {

    private final CaffeineEventCache l1;
    private final RedisReadCache l2;
    private final ReadCacheMetrics metrics;
    private final ReadCacheProperties properties;
    private final CacheLabControls controls;

    public L1Reconciler(CaffeineEventCache l1, RedisReadCache l2, ReadCacheMetrics metrics,
                        ReadCacheProperties properties, CacheLabControls controls) {
        this.l1 = l1;
        this.l2 = l2;
        this.metrics = metrics;
        this.properties = properties;
        this.controls = controls;
    }

    @Scheduled(fixedDelayString = "${activity.read-cache.reconcile.interval-ms:3000}")
    void scheduled() {
        if (properties.reconcile().enabled() && controls.reconcileEnabled()) {
            sweep();
        }
    }

    /** One sweep; returns the number of entries removed. */
    public int sweep() {
        List<UUID> resident = l1.residentKeys(properties.reconcile().batchSize());
        if (resident.isEmpty()) {
            return 0;
        }
        Map<UUID, Long> fences;
        try {
            fences = l2.fences(resident);
        } catch (CacheRedisUnavailableException e) {
            return 0;
        }
        int removed = 0;
        for (Map.Entry<UUID, Long> fence : fences.entrySet()) {
            Optional<CacheEnvelope> entry = l1.get(fence.getKey());
            if (entry.isPresent() && entry.get().revision() < fence.getValue()
                    && l1.invalidate(fence.getKey(), fence.getValue())) {
                removed++;
                metrics.invalidationProcessed("reconcile");
            }
        }
        return removed;
    }
}
