package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.NotificationProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;

/**
 * Inbox retention and the inbox size gauge.
 *
 * <p>Rows older than {@code notification.inbox.retention} (default 7 days) are deleted in bounded
 * batches. Deleting an inbox row re-opens the duplicate window for that event: a copy of it arriving
 * later would be applied again. This is acceptable only because the retention is chosen to be at
 * least the retention of the Kafka topic, after which the record cannot be redelivered anyway, and
 * because the projection's version guard and the notification intent's unique source event id still
 * protect the effects of events that were already applied.
 */
@Component
public class InboxMaintenance {

    private static final Logger log = LoggerFactory.getLogger(InboxMaintenance.class);

    private final JdbcTemplate jdbc;
    private final NotificationProperties properties;
    private final ConsumerMetrics metrics;

    public InboxMaintenance(JdbcTemplate jdbc, NotificationProperties properties, ConsumerMetrics metrics) {
        this.jdbc = jdbc;
        this.properties = properties;
        this.metrics = metrics;
    }

    @Scheduled(fixedDelayString = "${notification.inbox.cleanup-interval:5m}",
            initialDelayString = "${notification.inbox.cleanup-interval:5m}")
    public void scheduledCleanup() {
        try {
            int deleted = cleanup(Instant.now());
            if (deleted > 0) {
                log.info("Inbox cleanup deleted {} rows older than {}", deleted, properties.inbox().retention());
            }
        } catch (RuntimeException e) {
            log.warn("Inbox cleanup failed: {}", e.getClass().getSimpleName());
        }
    }

    /**
     * Deletes expired rows, oldest first, at most {@code cleanup-max-batches-per-run} batches of
     * {@code cleanup-batch-size} rows. Returns the number of rows deleted.
     */
    public int cleanup(Instant now) {
        Instant cutoff = now.minus(properties.inbox().retention());
        int batchSize = properties.inbox().cleanupBatchSize();
        int total = 0;
        for (int batch = 0; batch < properties.inbox().cleanupMaxBatchesPerRun(); batch++) {
            int deleted = jdbc.update(
                    "DELETE FROM inbox_events WHERE (consumer, event_id) IN ("
                            + "SELECT consumer, event_id FROM inbox_events WHERE received_at < ? "
                            + "ORDER BY received_at LIMIT ?)",
                    java.sql.Timestamp.from(cutoff), batchSize);
            total += deleted;
            if (deleted < batchSize) {
                break;
            }
        }
        return total;
    }

    @Scheduled(fixedDelayString = "${notification.inbox.metrics-refresh-interval:15s}")
    public void refreshInboxGauge() {
        try {
            Long rows = jdbc.queryForObject("SELECT count(*) FROM inbox_events", Long.class);
            metrics.inboxRows(rows == null ? 0 : rows);
        } catch (RuntimeException e) {
            // The gauge keeps its last value; the database outage is visible through readiness.
            log.debug("Inbox gauge refresh failed: {}", e.getClass().getSimpleName());
        }
    }
}
