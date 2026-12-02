package com.jay.outdoor.activity.readcache;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Delivers the transactional outbox ({@code cache_invalidation_outbox}, written by a trigger in
 * the same transaction as every metadata change) to Redis and to the other JVMs.
 *
 * <p>For each unpublished row, oldest first: (1) the Redis fence is raised and an older L2 entry is
 * removed, (2) this JVM's L1 is invalidated, (3) the revision is published on the pub/sub channel so
 * the other JVMs invalidate theirs, and then (4) the rows are marked published. Steps 1 to 4 run in
 * ONE database transaction holding {@code FOR UPDATE SKIP LOCKED}, so several instances share the
 * work without publishing a row twice at the same time, and any failure (Redis down) rolls back and
 * leaves the rows for the next tick.
 *
 * <p>Delivery is at least once. Duplicates and reordering are harmless because every consumer is
 * monotonic: the Lua script and L1 only ever raise a revision. The window between a database commit
 * and the fence advance is the poll delay plus the relay's own work (default 200 ms) while the
 * relay and Redis are healthy; while Redis is down it is the outage plus recovery.
 */
@ConditionalOnProperty(prefix = "activity.read-cache", name = "enabled", havingValue = "true", matchIfMissing = true)
@Component
public class CacheInvalidationRelay {

    private static final Logger log = LoggerFactory.getLogger(CacheInvalidationRelay.class);
    private static final Duration CLEANUP_EVERY = Duration.ofSeconds(60);
    /** CDC-mode trim: rows deleted per statement, and statements per trim run (a backlog drains over several runs). */
    static final int TRIM_BATCH_SIZE = 1_000;
    static final int TRIM_MAX_BATCHES_PER_RUN = 50;

    private record Row(long id, UUID resourceId, long revision, Instant createdAt) {
    }

    /** One batch never holds the scheduler thread or the row locks longer than this (a slow Redis, a big reseed). */
    private static final Duration BATCH_BUDGET = Duration.ofSeconds(1);
    private static final Duration WARN_EVERY = Duration.ofSeconds(30);
    private final java.util.concurrent.atomic.AtomicLong lastWarnNanos = new java.util.concurrent.atomic.AtomicLong(System.nanoTime() - WARN_EVERY.toNanos() - 1);

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final RedisReadCache l2;
    private final CaffeineEventCache l1;
    private final ReadCacheMetrics metrics;
    private final ReadCacheProperties properties;
    private final AtomicLong lastCleanupNanos = new AtomicLong(System.nanoTime());
    /** Separate from {@link #lastCleanupNanos}: the first CDC trim is due at once, relay-mode cleanup is unchanged. */
    private final AtomicLong lastTrimNanos = new AtomicLong(System.nanoTime() - CLEANUP_EVERY.toNanos() - 1);

    @Autowired
    public CacheInvalidationRelay(DataSource dataSource, PlatformTransactionManager transactionManager,
                                  RedisReadCache l2, CaffeineEventCache l1,
                                  ReadCacheMetrics metrics, ReadCacheProperties properties) {
        this.jdbc = new JdbcTemplate(dataSource);
        this.tx = new TransactionTemplate(transactionManager);
        this.l2 = l2;
        this.l1 = l1;
        this.metrics = metrics;
        this.properties = properties;
    }

    @Scheduled(fixedDelayString = "${activity.read-cache.relay.delay-ms:200}")
    void poll() {
        if (!properties.invalidation().mode().relayEnabled()) {
            // CDC mode: Debezium delivers the change, so this relay does not poll. The trigger still
            // writes cache_invalidation_outbox and nothing would ever mark those rows published, so
            // the table is only trimmed here (rows older than the retention, published or not). This
            // runs whatever relay.pollEnabled says: that switch is about delivering, not about keeping
            // the table from growing without bound.
            trimUnconsumedOutbox();
            return;
        }
        if (!properties.relay().pollEnabled()) {
            return;
        }
        try {
            runOnce();
            cleanupIfDue();
        } catch (RuntimeException e) {
            metrics.invalidationFailed("relay");
            long now = System.nanoTime();
            long last = lastWarnNanos.get();
            if (now - last > WARN_EVERY.toNanos() && lastWarnNanos.compareAndSet(last, now)) {
                log.warn("Cache invalidation relay failed; the rows stay in the outbox and are retried every tick "
                        + "(this warning is logged at most every {} s) ({})", WARN_EVERY.toSeconds(), e.getClass().getSimpleName());
            }
        }
    }

    /** One batch. Returns the number of rows published. Public so tests and the lab can drive it. */
    public int runOnce() {
        Integer published = tx.execute(status -> {
            List<Row> rows = jdbc.query("""
                    SELECT id, resource_id, revision, created_at FROM cache_invalidation_outbox
                    WHERE published_at IS NULL ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED""",
                    (rs, i) -> new Row(rs.getLong("id"), rs.getObject("resource_id", UUID.class),
                            rs.getLong("revision"),
                            rs.getObject("created_at", java.time.OffsetDateTime.class).toInstant()),
                    properties.relay().batchSize());
            metrics.outboxPending(rows.size());
            if (rows.isEmpty()) {
                return 0;
            }
            List<Row> done = new java.util.ArrayList<>(rows.size());
            long deadline = System.nanoTime() + BATCH_BUDGET.toNanos();
            for (Row row : rows) {
                // The row is COMMITTED, so the local L1 may be invalidated whatever happens to Redis next:
                // doing it first keeps this JVM fresh even while Redis is down (the batch then rolls back).
                l1.invalidate(row.resourceId(), row.revision());
                l2.invalidate(row.resourceId(), row.revision());       // throws when Redis is down: rollback
                metrics.invalidationProcessed("relay");
                l2.publish(row.resourceId(), row.revision(), row.createdAt().toEpochMilli());
                metrics.invalidationPublished();
                metrics.invalidationLag(Duration.between(row.createdAt(), Instant.now()));
                done.add(row);
                if (System.nanoTime() > deadline) {
                    break;      // a slow Redis must not hold this thread or the row locks for long; the rest waits for the next tick
                }
            }
            Long[] ids = done.stream().map(Row::id).toArray(Long[]::new);
            jdbc.update("UPDATE cache_invalidation_outbox SET published_at = clock_timestamp() WHERE id = ANY (?)",
                    ps -> ps.setArray(1, ps.getConnection().createArrayOf("bigint", ids)));
            return done.size();
        });
        return published == null ? 0 : published;
    }

    /**
     * CDC mode only: deletes rows older than the retention whether or not they were published, at the
     * cleanup cadence. Without it the outbox would grow forever because the relay that marks rows
     * published is switched off. Switching back to the relay later loses at most the retention window
     * of pending invalidations, which the L1 TTL and the L2 TTL bound anyway.
     */
    void trimUnconsumedOutbox() {
        long now = System.nanoTime();
        long last = lastTrimNanos.get();
        if (now - last < CLEANUP_EVERY.toNanos() || !lastTrimNanos.compareAndSet(last, now)) {
            return;
        }
        try {
            trimNow();
        } catch (RuntimeException e) {
            metrics.invalidationFailed("outbox_trim");
            log.warn("Could not trim the cache invalidation outbox in CDC mode ({})", e.getClass().getSimpleName());
        }
    }

    /** The trim itself, without the cadence guard (tests); returns the number of rows deleted. */
    int trimNow() {
        return trimNow(TRIM_BATCH_SIZE, TRIM_MAX_BATCHES_PER_RUN);
    }

    /**
     * Deletes in batches of {@code batchSize} (primary-key ordered, {@code SKIP LOCKED}), each batch its
     * own short statement, so a large backlog never holds one long delete or a long lock. Stops when a
     * batch comes back short or after {@code maxBatches}; the next run continues.
     */
    int trimNow(int batchSize, int maxBatches) {
        int total = 0;
        for (int i = 0; i < maxBatches; i++) {
            int deleted = jdbc.update("""
                    DELETE FROM cache_invalidation_outbox WHERE id IN (
                      SELECT id FROM cache_invalidation_outbox
                      WHERE created_at < clock_timestamp() - make_interval(secs => ?)
                      ORDER BY id LIMIT ? FOR UPDATE SKIP LOCKED)""",
                    (double) properties.relay().retention().toSeconds(), batchSize);
            total += deleted;
            if (deleted < batchSize) {
                break;
            }
        }
        return total;
    }

    /** Deletes published rows older than the retention, so the table stays small. */
    void cleanupIfDue() {
        long now = System.nanoTime();
        long last = lastCleanupNanos.get();
        if (now - last < CLEANUP_EVERY.toNanos() || !lastCleanupNanos.compareAndSet(last, now)) {
            return;
        }
        jdbc.update("DELETE FROM cache_invalidation_outbox WHERE published_at IS NOT NULL "
                + "AND published_at < clock_timestamp() - make_interval(secs => ?)",
                (double) properties.relay().retention().toSeconds());
    }
}
