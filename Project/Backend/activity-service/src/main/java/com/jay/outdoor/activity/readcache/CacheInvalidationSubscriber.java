package com.jay.outdoor.activity.readcache;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;

/**
 * Receives "id|revision|commitMillis" from the pub/sub channel and applies it to this JVM's L1.
 * Pub/sub is fire-and-forget: a JVM that is down, partitioned or reconnecting misses messages, which
 * is why {@link L1Reconciler} and the L1 TTL exist. Duplicates and reordering are harmless
 * ({@link CaffeineEventCache#invalidate} is monotonic).
 */
@ConditionalOnProperty(prefix = "activity.read-cache", name = "enabled", havingValue = "true", matchIfMissing = true)
@Component
public class CacheInvalidationSubscriber implements MessageListener {

    private static final Logger log = LoggerFactory.getLogger(CacheInvalidationSubscriber.class);

    private final CaffeineEventCache l1;
    private final ReadCacheMetrics metrics;
    private final CacheLabControls controls;

    public CacheInvalidationSubscriber(CaffeineEventCache l1, ReadCacheMetrics metrics, CacheLabControls controls) {
        this.l1 = l1;
        this.metrics = metrics;
        this.controls = controls;
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        if (controls.droppingInvalidations()) {            // lab only: a simulated missed notification
            metrics.invalidationFailed("dropped_by_lab");
            return;
        }
        String body = new String(message.getBody(), StandardCharsets.UTF_8);
        try {
            String[] parts = body.split("\\|");
            UUID id = UUID.fromString(parts[0]);
            long revision = Long.parseLong(parts[1]);
            l1.invalidate(id, revision);
            metrics.invalidationProcessed("pubsub");
            if (parts.length > 2) {
                long lagMs = System.currentTimeMillis() - Long.parseLong(parts[2]);
                metrics.invalidationLag(Duration.ofMillis(Math.max(0, lagMs)));
            }
        } catch (RuntimeException e) {
            metrics.invalidationFailed("pubsub_parse");
            log.warn("Ignored an unreadable invalidation message");
        }
    }
}
