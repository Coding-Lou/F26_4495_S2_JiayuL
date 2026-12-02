package com.jay.outdoor.activity.events;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Retention and table gauges of the domain outbox. Exists only when the domain outbox is enabled.
 *
 * <p>Cleanup deletes rows older than {@code retention} in bounded batches (never a newer row, never
 * one huge DELETE), skipping rows another replica is already deleting. Debezium's outbox router
 * ignores deletes, so cleanup never affects what was published. The gauges come from ONE cheap
 * aggregate query on a timer, not from a query per scrape.
 */
@ConditionalOnProperty(prefix = "activity.events.domain-outbox", name = "enabled", havingValue = "true")
@Component
public class DomainOutboxMaintenance {

    private static final Logger log = LoggerFactory.getLogger(DomainOutboxMaintenance.class);

    /** A single run stops after this many batches; the next run continues. */
    static final int MAX_BATCHES_PER_RUN = 20;

    private final JdbcTemplate jdbc;
    private final DomainOutboxProperties properties;
    private final DomainOutboxMetrics metrics;

    public DomainOutboxMaintenance(JdbcTemplate jdbc, DomainOutboxProperties properties, DomainOutboxMetrics metrics) {
        this.jdbc = jdbc;
        this.properties = properties;
        this.metrics = metrics;
    }

    @Scheduled(fixedDelayString = "${activity.events.domain-outbox.cleanup-interval:60s}",
            initialDelayString = "${activity.events.domain-outbox.cleanup-interval:60s}")
    void scheduledCleanup() {
        try {
            cleanupOnce();
        } catch (RuntimeException e) {
            log.warn("Domain outbox cleanup failed; it is retried at the next interval ({})", e.getClass().getSimpleName());
        }
    }

    @Scheduled(fixedDelayString = "${activity.events.domain-outbox.stats-interval:15s}")
    void scheduledStats() {
        try {
            refreshStats();
        } catch (RuntimeException e) {
            log.warn("Domain outbox statistics refresh failed ({})", e.getClass().getSimpleName());
        }
    }

    /** Deletes expired rows in bounded batches; returns the number deleted. */
    public int cleanupOnce() {
        int total = 0;
        double retentionSeconds = (double) properties.retention().toSeconds();
        for (int batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
            int deleted = jdbc.update("""
                    DELETE FROM registration_domain_outbox WHERE id IN (
                        SELECT id FROM registration_domain_outbox
                        WHERE created_at < clock_timestamp() - make_interval(secs => ?)
                        ORDER BY created_at LIMIT ? FOR UPDATE SKIP LOCKED)""",
                    retentionSeconds, properties.cleanupBatch());
            total += deleted;
            if (deleted < properties.cleanupBatch()) {
                break;
            }
        }
        metrics.cleanupDeleted(total);
        return total;
    }

    /** Refreshes {@code otc.events.outbox.rows} and {@code otc.events.outbox.oldest.age.seconds}. */
    public void refreshStats() {
        jdbc.query("SELECT count(*) AS n, min(created_at) AS oldest FROM registration_domain_outbox", rs -> {
            java.time.OffsetDateTime oldest = rs.getObject("oldest", java.time.OffsetDateTime.class);
            metrics.tableStats(rs.getLong("n"), oldest == null ? null : oldest.toInstant());
        });
    }
}
