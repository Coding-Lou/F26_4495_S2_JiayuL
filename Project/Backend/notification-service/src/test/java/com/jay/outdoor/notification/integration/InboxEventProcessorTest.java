package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import com.jay.outdoor.notification.consumer.ConsumerMetrics;
import com.jay.outdoor.notification.consumer.ConsumerStrategy;
import com.jay.outdoor.notification.consumer.InboxEventProcessor;
import com.jay.outdoor.notification.consumer.InboxMaintenance;
import com.jay.outdoor.notification.consumer.ProcessingResult;
import com.jay.outdoor.notification.event.EventEnvelope;
import com.jay.outdoor.notification.lab.FaultInjector;
import com.jay.outdoor.notification.lab.FaultMode;
import com.jay.outdoor.notification.lab.LabStateQueries;
import com.jay.outdoor.notification.support.Events;
import com.jay.outdoor.notification.support.SimulatedHalt;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class InboxEventProcessorTest extends AbstractDatabaseTest {

    @Autowired InboxEventProcessor processor;
    @Autowired JdbcTemplate jdbc;
    @Autowired FaultInjector faults;
    @Autowired ConsumerStrategy strategy;
    @Autowired LabStateQueries queries;
    @Autowired InboxMaintenance maintenance;
    @Autowired MeterRegistry meters;

    @BeforeEach
    @AfterEach
    void clean() {
        faults.arm(FaultMode.NONE, 0);
        strategy.set(ConsumerMode.INBOX);
        queries.reset();
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }

    private long intentCount(UUID sourceEventId) {
        return jdbc.queryForObject("SELECT count(*) FROM notification_intents WHERE source_event_id = ?", Long.class,
                sourceEventId);
    }

    private String projectionStatus(UUID registrationId) {
        return jdbc.queryForObject("SELECT status || ':' || aggregate_version FROM registration_projection "
                + "WHERE registration_id = ?", String.class, registrationId);
    }

    @Test
    void migrationCreatesTheSchemaAndTheParticipationView() {
        assertThat(count("inbox_events")).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM information_schema.views "
                + "WHERE table_name = 'group_event_participation'", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM information_schema.tables "
                + "WHERE table_name = 'notification_intents_unsafe_lab' AND table_schema = 'public'", Long.class))
                .as("the unsafe lab table is not created by Flyway").isIn(0L, 1L);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM flyway_schema_history WHERE script LIKE '%unsafe%'",
                Long.class)).isZero();
    }

    @Test
    void oneEventWritesInboxProjectionAndIntentInOneTransaction() {
        UUID reg = UUID.randomUUID();
        UUID grp = UUID.randomUUID();
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), reg, grp, 1);

        ProcessingResult result = processor.process(e);

        assertThat(result.duplicate()).isFalse();
        assertThat(result.projectionRows()).isEqualTo(1);
        assertThat(result.intentRows()).isEqualTo(1);
        assertThat(count("inbox_events")).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT processed_at IS NOT NULL FROM inbox_events WHERE event_id = ?",
                Boolean.class, e.eventId())).isTrue();
        assertThat(jdbc.queryForObject("SELECT consumer FROM inbox_events", String.class))
                .isEqualTo(InboxEventProcessor.CONSUMER);
        assertThat(projectionStatus(reg)).isEqualTo("CONFIRMED:1");
        assertThat(jdbc.queryForObject("SELECT intent_type || '/' || status || '/' || recipient_ref "
                + "FROM notification_intents WHERE source_event_id = ?", String.class, e.eventId()))
                .isEqualTo("CONFIRMATION/PENDING/lab-user-test");
        assertThat(queries.participation(grp)).containsEntry("confirmed", 1L);
    }

    @Test
    void aFailureAfterTheStatementsRollsEverythingBack() {
        UUID reg = UUID.randomUUID();
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), reg, UUID.randomUUID(), 1);
        faults.arm(FaultMode.CRASH_BEFORE_COMMIT, 1);

        assertThatThrownBy(() -> processor.process(e)).isInstanceOf(SimulatedHalt.class);

        assertThat(count("inbox_events")).as("no inbox row without the effect").isZero();
        assertThat(count("registration_projection")).isZero();
        assertThat(count("notification_intents")).isZero();

        // The same event processed afterwards (the redelivery) is a first-time event, not a duplicate.
        ProcessingResult retry = processor.process(e);
        assertThat(retry.duplicate()).isFalse();
        assertThat(count("inbox_events")).isEqualTo(1);
        assertThat(count("notification_intents")).isEqualTo(1);
    }

    @Test
    void theSameEventIdTwiceIsOneEffect() {
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        double duplicatesBefore = meters.counter("otc.consumer.events", "outcome", "duplicate").count();

        assertThat(processor.process(e).duplicate()).isFalse();
        assertThat(processor.process(e).duplicate()).isTrue();
        assertThat(processor.process(e).duplicate()).isTrue();

        assertThat(count("inbox_events")).isEqualTo(1);
        assertThat(count("registration_projection")).isEqualTo(1);
        assertThat(count("notification_intents")).isEqualTo(1);
        assertThat(meters.counter("otc.consumer.events", "outcome", "duplicate").count() - duplicatesBefore)
                .isEqualTo(2.0);
    }

    @Test
    void fiftyConcurrentDeliveriesOfOneEventIdProduceExactlyOneEffect() throws Exception {
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        int threads = 50;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        CountDownLatch ready = new CountDownLatch(threads);
        CountDownLatch go = new CountDownLatch(1);
        List<Future<ProcessingResult>> futures = new ArrayList<>();
        try {
            for (int i = 0; i < threads; i++) {
                futures.add(pool.submit(() -> {
                    ready.countDown();
                    go.await();
                    return processor.process(e);
                }));
            }
            ready.await();
            go.countDown();
            int fresh = 0;
            int duplicates = 0;
            for (Future<ProcessingResult> f : futures) {
                if (f.get().duplicate()) {
                    duplicates++;
                } else {
                    fresh++;
                }
            }
            assertThat(fresh).isEqualTo(1);
            assertThat(duplicates).isEqualTo(threads - 1);
        } finally {
            pool.shutdownNow();
        }
        assertThat(count("inbox_events")).isEqualTo(1);
        assertThat(count("registration_projection")).isEqualTo(1);
        assertThat(count("notification_intents")).isEqualTo(1);
    }

    @Test
    void concurrentDistinctEventsOfOneRegistrationNeverRegress() throws Exception {
        UUID reg = UUID.randomUUID();
        UUID grp = UUID.randomUUID();
        int threads = 20;
        ExecutorService pool = Executors.newFixedThreadPool(threads);
        long changed = 0;
        try {
            List<Future<ProcessingResult>> futures = new ArrayList<>();
            for (int v = 1; v <= threads; v++) {
                long version = v;
                futures.add(pool.submit(() -> processor.process(version % 2 == 0
                        ? Events.cancelled(UUID.randomUUID(), reg, grp, version)
                        : Events.confirmed(UUID.randomUUID(), reg, grp, version))));
            }
            for (Future<ProcessingResult> f : futures) {
                changed += f.get().projectionRows();
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(projectionStatus(reg)).isEqualTo("CANCELLED:20");
        assertThat(count("inbox_events")).isEqualTo(threads);
        // CHANGED BEHAVIOUR (review fix M2): an intent exists only for an event that actually changed the
        // projection. Which of the concurrent versions arrive "stale" depends on the interleaving, so the
        // number of intents equals the number of changed projection rows (at least the winning v20, at
        // most one per version), never one per delivered event.
        assertThat(changed).isBetween(1L, (long) threads);
        assertThat(count("notification_intents")).isEqualTo(changed);
    }

    @Test
    void anOlderVersionNeverOverwritesNewerStateEvenWhenItArrivesLater() {
        UUID reg = UUID.randomUUID();
        UUID grp = UUID.randomUUID();
        EventEnvelope cancelledV2 = Events.cancelled(UUID.randomUUID(), reg, grp, 2);
        EventEnvelope confirmedV1 = Events.confirmed(UUID.randomUUID(), reg, grp, 1);

        processor.process(cancelledV2);
        ProcessingResult late = processor.process(confirmedV1);

        assertThat(projectionStatus(reg)).isEqualTo("CANCELLED:2");
        assertThat(late.duplicate()).isFalse();
        assertThat(late.projectionRows()).as("the stale event changed no projection row").isZero();
        // CHANGED BEHAVIOUR (review fix M2): the intent is created only when the projection row actually
        // changed. The old version inserted an intent for the stale CONFIRMED v1 as well, i.e. it would
        // have announced a confirmation for a registration whose current state is already CANCELLED.
        assertThat(late.intentRows()).as("a stale event creates no notification intent").isZero();
        assertThat(intentCount(confirmedV1.eventId())).isZero();
        assertThat(intentCount(cancelledV2.eventId())).isEqualTo(1);
        assertThat(count("notification_intents")).as("exactly the cancellation intent").isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT intent_type FROM notification_intents WHERE source_event_id = ?",
                String.class, cancelledV2.eventId())).isEqualTo(cancelledV2.eventType().intentType());
        // The stale event is still recorded in the inbox (it was received and handled, just without effect).
        assertThat(jdbc.queryForObject("SELECT count(*) FROM inbox_events WHERE event_id = ?", Long.class,
                confirmedV1.eventId())).isEqualTo(1);
        assertThat(queries.participation(grp)).containsEntry("confirmed", 0L).containsEntry("cancelled", 1L);
    }

    @Test
    void aNewerVersionCreatesItsIntentAndAStaleOneDoesNot() {
        UUID reg = UUID.randomUUID();
        UUID grp = UUID.randomUUID();
        EventEnvelope v1 = Events.confirmed(UUID.randomUUID(), reg, grp, 1);
        EventEnvelope v2 = Events.cancelled(UUID.randomUUID(), reg, grp, 2);
        EventEnvelope sameVersionOtherEvent = Events.confirmed(UUID.randomUUID(), reg, grp, 2);

        assertThat(processor.process(v1).intentRows()).isEqualTo(1);
        assertThat(processor.process(v2).intentRows()).isEqualTo(1);
        assertThat(processor.process(sameVersionOtherEvent).intentRows()).as("not strictly newer: no change, no intent").isZero();

        assertThat(projectionStatus(reg)).isEqualTo("CANCELLED:2");
        assertThat(count("notification_intents")).isEqualTo(2);
        // A duplicate delivery still skips everything.
        ProcessingResult duplicate = processor.process(v2);
        assertThat(duplicate.duplicate()).isTrue();
        assertThat(count("notification_intents")).isEqualTo(2);
    }

    @Test
    void versionOneTwiceIsIdempotentAndVersionsOutOfOrderConverge() {
        UUID reg = UUID.randomUUID();
        UUID grp = UUID.randomUUID();
        EventEnvelope v1 = Events.confirmed(UUID.randomUUID(), reg, grp, 1);
        processor.process(v1);
        processor.process(v1);
        assertThat(projectionStatus(reg)).isEqualTo("CONFIRMED:1");
        // A different event id with the same aggregate version does not change the projection either.
        assertThat(processor.process(Events.confirmed(UUID.randomUUID(), reg, grp, 1)).projectionRows()).isZero();

        // 10, 12, 11, 12, 13 (E09): the highest version wins, whatever the arrival order.
        UUID reg2 = UUID.randomUUID();
        for (long v : new long[]{10, 12, 11, 12, 13}) {
            processor.process(v % 2 == 0 ? Events.cancelled(UUID.randomUUID(), reg2, grp, v)
                    : Events.confirmed(UUID.randomUUID(), reg2, grp, v));
        }
        assertThat(projectionStatus(reg2)).isEqualTo("CONFIRMED:13");
    }

    @Test
    void theDatabaseEnforcesTheUniquenessItself() {
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        processor.process(e);

        assertThatThrownBy(() -> jdbc.update("INSERT INTO inbox_events (consumer, event_id) VALUES (?, ?)",
                InboxEventProcessor.CONSUMER, e.eventId())).isInstanceOf(DuplicateKeyException.class);
        // The same event id for ANOTHER consumer identity is a different row (the key is the pair).
        jdbc.update("INSERT INTO inbox_events (consumer, event_id) VALUES (?, ?)", "another-consumer", e.eventId());
        assertThatThrownBy(() -> jdbc.update("INSERT INTO notification_intents (id, source_event_id, intent_type, "
                + "recipient_ref, group_event_id) VALUES (?, ?, 'CONFIRMATION', 'x', ?)",
                UUID.randomUUID(), e.eventId(), UUID.randomUUID())).isInstanceOf(DuplicateKeyException.class);
        assertThatThrownBy(() -> jdbc.update("INSERT INTO registration_projection (registration_id, group_event_id, "
                + "participant_ref, status, aggregate_version) VALUES (?, ?, 'x', 'CONFIRMED', 1)",
                e.payload().registrationId(), UUID.randomUUID())).isInstanceOf(DuplicateKeyException.class);
    }

    @Test
    void theUnsafeBaselineVisiblyCreatesDuplicateEffectsWhileTheInboxModeDoesNot() {
        EventEnvelope e = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        strategy.set(ConsumerMode.UNSAFE_NO_INBOX);
        for (int i = 0; i < 4; i++) {
            processor.process(e);
        }
        assertThat(queries.counts()).containsEntry("unsafeLabIntents", 4L)
                .containsEntry("inboxRows", 0L).containsEntry("notificationIntents", 0L);

        strategy.set(ConsumerMode.INBOX);
        // CHANGED (review fix M2): the unsafe phase already wrote this registration's projection at version 1,
        // so replaying THE SAME event in inbox mode would change no projection row and (correctly) create no
        // intent. A fresh logical event shows the inbox protection: four deliveries, one effect.
        EventEnvelope fresh = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        for (int i = 0; i < 4; i++) {
            processor.process(fresh);
        }
        assertThat(queries.counts()).containsEntry("notificationIntents", 1L).containsEntry("inboxRows", 1L)
                .containsEntry("unsafeLabIntents", 4L);
    }

    @Test
    void cleanupDeletesOnlyRowsOlderThanTheRetention() {
        EventEnvelope fresh = Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
        processor.process(fresh);
        for (int i = 0; i < 25; i++) {
            jdbc.update("INSERT INTO inbox_events (consumer, event_id, received_at) VALUES (?, ?, ?)",
                    InboxEventProcessor.CONSUMER, UUID.randomUUID(),
                    java.sql.Timestamp.from(Instant.now().minus(8, ChronoUnit.DAYS)));
        }
        assertThat(count("inbox_events")).isEqualTo(26);

        int deleted = maintenance.cleanup(Instant.now());

        assertThat(deleted).isEqualTo(25);
        assertThat(count("inbox_events")).isEqualTo(1);
        // Documented consequence: the pruned id is no longer recognised as a duplicate.
        maintenance.refreshInboxGauge();
        assertThat(meters.get("otc.consumer.inbox.rows").gauge().value()).isEqualTo(1.0);
    }
}
