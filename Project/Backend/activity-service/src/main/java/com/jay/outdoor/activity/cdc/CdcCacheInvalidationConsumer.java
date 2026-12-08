package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.CacheRedisUnavailableException;
import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import com.jay.outdoor.activity.readcache.ReadCacheMetrics;
import com.jay.outdoor.activity.readcache.RedisReadCache;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;

import java.time.Duration;
import java.util.OptionalLong;

/**
 * Cache invalidation driven by Debezium change records of {@code group_events} (pipeline A,
 * docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md ADR-2 and ADR-4).
 *
 * <p><b>One record, one outcome.</b> A record is parsed ({@link DebeziumChangeParser}), classified, and
 * applied in this order, the same as the polling relay and for the same reason:
 * <ol>
 *   <li>this JVM's L1 is invalidated first (the change is committed; Redis may be down);</li>
 *   <li>the Redis fence is raised and an older L2 entry removed ({@code rc-invalidate.lua}, which never
 *       lowers a fence, so duplicates and reordering are harmless);</li>
 *   <li>the revision is published on Pub/Sub, so every replica's {@code CacheInvalidationSubscriber}
 *       clears its own L1 (a Kafka consumer group delivers a record to one member only).</li>
 * </ol>
 * The publish is repeated even when the Lua script answers NOOP: a retry after a failed publish would
 * otherwise never reach the other replicas.
 *
 * <p><b>Offsets.</b> The offset is committed ({@link Acknowledgment#acknowledge()}) only AFTER the
 * invalidation succeeded, so a crash, a Redis outage or a failed publish redelivers the record. While
 * Redis is unavailable the error handler retries with capped exponential backoff and never gives up,
 * which stalls the partition on purpose: skipping an invalidation would leave a stale entry readable.
 * Records that can never be processed go to the dead-letter topic (see {@link CdcConsumerConfiguration}).
 *
 * <p>Irrelevant changes (only {@code seats_taken}/{@code updated_at} moved) and tombstones are
 * acknowledged and counted, nothing else.
 */
public class CdcCacheInvalidationConsumer {

    public static final String LISTENER_ID = "cdcCacheInvalidation";

    private static final Logger log = LoggerFactory.getLogger(CdcCacheInvalidationConsumer.class);

    private final DebeziumChangeParser parser;
    private final CaffeineEventCache l1;
    private final RedisReadCache l2;
    private final ReadCacheMetrics cacheMetrics;
    private final CdcMetrics metrics;

    public CdcCacheInvalidationConsumer(DebeziumChangeParser parser, CaffeineEventCache l1, RedisReadCache l2,
                                        ReadCacheMetrics cacheMetrics, CdcMetrics metrics) {
        this.parser = parser;
        this.l1 = l1;
        this.l2 = l2;
        this.cacheMetrics = cacheMetrics;
        this.metrics = metrics;
    }

    @KafkaListener(id = LISTENER_ID, idIsGroup = false,
            topics = "${activity.read-cache.invalidation.cdc.topic:otc.public.group_events}",
            groupId = "${activity.read-cache.invalidation.cdc.group-id:cache-invalidation}",
            containerFactory = CdcConsumerConfiguration.CONTAINER_FACTORY,
            concurrency = "1")
    public void onRecord(ConsumerRecord<byte[], byte[]> record, Acknowledgment acknowledgment) {
        long receivedAtMs = System.currentTimeMillis();
        long startNanos = System.nanoTime();
        try {
            handle(record.value(), receivedAtMs);
            acknowledgment.acknowledge();               // only after the effect succeeded
        } catch (InvalidChangeRecordException | CacheRedisUnavailableException e) {
            throw e;                                    // already counted with its own stage
        } catch (RuntimeException e) {
            metrics.failure("unexpected");
            throw e;
        } finally {
            metrics.processing(Duration.ofNanos(System.nanoTime() - startNanos));
        }
    }

    /**
     * Parses and applies one record value (public so tests can drive the same path without a broker).
     * Returns normally when the record is fully handled and may be acknowledged; throws otherwise.
     */
    public void handle(byte[] value, long receivedAtMs) {
        ParsedRecord parsed;
        try {
            parsed = parser.parse(value);
        } catch (InvalidChangeRecordException e) {
            metrics.record("unknown", "invalid");
            metrics.failure("parse");
            log.warn("A CDC record could not be understood and goes to the dead-letter topic ({})", e.getMessage());
            throw e;
        }
        if (parsed instanceof ParsedRecord.Tombstone) {
            metrics.record("none", "tombstone");
            return;
        }
        apply((ChangeEvent) parsed, receivedAtMs);
    }

    /** Applies one change; see the class comment for the order. */
    public void apply(ChangeEvent change, long receivedAtMs) {
        String op = change.op().code();
        OptionalLong revision = change.invalidationRevision();
        if (change.sourceTsMs() != null) {
            metrics.commitToReceived(receivedAtMs - change.sourceTsMs());
        }
        if (revision.isEmpty()) {
            metrics.record(op, "irrelevant");
            return;
        }
        long target = revision.getAsLong();

        l1.invalidate(change.id(), target);
        String code;
        try {
            code = l2.invalidate(change.id(), target);
        } catch (CacheRedisUnavailableException e) {
            metrics.failure("redis");
            throw e;
        }
        long fenceAtMs = System.currentTimeMillis();
        if (change.sourceTsMs() != null) {
            metrics.commitToFence(fenceAtMs - change.sourceTsMs());
        }
        try {
            // The commit time travels with the message, so each replica measures commit to its own L1 clear.
            l2.publish(change.id(), target, change.sourceTsMs() != null ? change.sourceTsMs() : fenceAtMs);
        } catch (CacheRedisUnavailableException e) {
            metrics.failure("publish");
            throw e;
        }
        cacheMetrics.invalidationProcessed("cdc");
        cacheMetrics.invalidationPublished();
        metrics.record(op, "NOOP".equals(code) ? "noop" : "applied");
    }
}
