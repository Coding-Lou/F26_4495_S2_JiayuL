package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import com.jay.outdoor.notification.event.EventEnvelope;
import com.jay.outdoor.notification.lab.FaultInjector;
import com.jay.outdoor.notification.lab.UnsafeLabRepository;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.UUID;

/**
 * Applies one event in a single database transaction (design document section 4.6a):
 *
 * <ol>
 *   <li>{@code INSERT INTO inbox_events ... ON CONFLICT DO NOTHING}; zero rows means a duplicate and
 *       no effect is applied;</li>
 *   <li>upsert {@code registration_projection} only when the event's {@code aggregate_version} is
 *       strictly newer than the stored one, so an out-of-order or replayed older event never
 *       overwrites newer state;</li>
 *   <li>{@code INSERT INTO notification_intents ... ON CONFLICT (source_event_id) DO NOTHING}, only
 *       when that projection row actually changed: an event the version guard rejected as stale
 *       (a replayed or out-of-order older event) must not notify anyone about a state that is no
 *       longer the registration's current state.</li>
 * </ol>
 *
 * The caller acknowledges the Kafka offset only after this method returned, i.e. after the commit.
 * PostgreSQL uniqueness is the correctness boundary: there is no in-memory set, no cache and no
 * check-then-insert, so any number of concurrent deliveries of one event id yield one inbox row and
 * one effect (a concurrent inserter simply waits for the first transaction and then does nothing).
 */
@Service
public class InboxEventProcessor {

    /** The inbox identity of this consumer. Part of the primary key. */
    public static final String CONSUMER = "notification-projection";

    private static final String INSERT_INBOX =
            "INSERT INTO inbox_events (consumer, event_id) VALUES (?, ?) ON CONFLICT (consumer, event_id) DO NOTHING";
    private static final String MARK_PROCESSED =
            "UPDATE inbox_events SET processed_at = clock_timestamp() WHERE consumer = ? AND event_id = ?";
    private static final String UPSERT_PROJECTION =
            "INSERT INTO registration_projection (registration_id, group_event_id, participant_ref, status, aggregate_version, updated_at) "
                    + "VALUES (?, ?, ?, ?, ?, now()) "
                    + "ON CONFLICT (registration_id) DO UPDATE SET "
                    + "group_event_id = EXCLUDED.group_event_id, participant_ref = EXCLUDED.participant_ref, "
                    + "status = EXCLUDED.status, aggregate_version = EXCLUDED.aggregate_version, updated_at = now() "
                    + "WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version";
    private static final String INSERT_INTENT =
            "INSERT INTO notification_intents (id, source_event_id, intent_type, recipient_ref, group_event_id) "
                    + "VALUES (?, ?, ?, ?, ?) ON CONFLICT (source_event_id) DO NOTHING";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final ConsumerStrategy strategy;
    private final FaultInjector faults;
    private final UnsafeLabRepository unsafe;
    private final ConsumerMetrics metrics;

    public InboxEventProcessor(JdbcTemplate jdbc, PlatformTransactionManager transactionManager,
                               ConsumerStrategy strategy, FaultInjector faults, UnsafeLabRepository unsafe,
                               ConsumerMetrics metrics) {
        this.jdbc = jdbc;
        this.transaction = new TransactionTemplate(transactionManager);
        this.transaction.setTimeout(15);
        this.strategy = strategy;
        this.faults = faults;
        this.unsafe = unsafe;
        this.metrics = metrics;
    }

    public ProcessingResult process(EventEnvelope event) {
        ConsumerMode mode = strategy.current();
        if (mode == ConsumerMode.UNSAFE_NO_INBOX) {
            unsafe.ensureTable();
        }
        ProcessingResult result = transaction.execute(status -> apply(event, mode));
        if (result == null) {
            throw new IllegalStateException("Transaction returned no result");
        }
        // Counters are touched only after the commit, so a rolled back attempt is never counted.
        if (result.duplicate()) {
            metrics.outcome(ConsumerMetrics.Outcome.DUPLICATE);
        } else {
            metrics.outcome(ConsumerMetrics.Outcome.PROCESSED);
            metrics.effects(result.projectionRows(), result.intentRows());
            metrics.commitToEffect(event.occurredAt(), Instant.now());
        }
        return result;
    }

    private ProcessingResult apply(EventEnvelope event, ConsumerMode mode) {
        if (mode == ConsumerMode.INBOX) {
            int inserted = jdbc.update(INSERT_INBOX, CONSUMER, event.eventId());
            if (inserted == 0) {
                return ProcessingResult.duplicateEvent();
            }
        }
        int projectionRows = jdbc.update(UPSERT_PROJECTION,
                event.payload().registrationId(), event.payload().groupEventId(), event.payload().participantRef(),
                event.payload().status(), event.aggregateVersion());
        int intentRows;
        if (mode == ConsumerMode.INBOX) {
            // Only when the projection row actually changed. Stale by the version guard (projectionRows == 0):
            // the projection kept its newer state, so no intent is created for it either.
            intentRows = projectionRows == 1
                    ? jdbc.update(INSERT_INTENT, UUID.randomUUID(), event.eventId(),
                            event.eventType().intentType(), event.payload().participantRef(), event.payload().groupEventId())
                    : 0;
        } else {
            // Lab-only UNSAFE_NO_INBOX baseline: deliberately unprotected (duplicates must create duplicate effects).
            intentRows = unsafe.insert(event, event.eventType().intentType());
        }
        // Crash point: statements have run, nothing is committed yet. A real process death here aborts
        // the transaction through the lost connection.
        faults.beforeCommit();
        if (mode == ConsumerMode.INBOX) {
            jdbc.update(MARK_PROCESSED, CONSUMER, event.eventId());
        }
        return new ProcessingResult(false, projectionRows, intentRows);
    }
}
