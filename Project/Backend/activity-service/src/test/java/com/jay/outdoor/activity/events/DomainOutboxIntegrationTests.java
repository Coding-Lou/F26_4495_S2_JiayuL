package com.jay.outdoor.activity.events;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.RegistrationFailureReason;
import com.jay.outdoor.activity.redis.AdmissionResult;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationException;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService.Fulfillment;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The domain outbox, enabled: real PostgreSQL and Redis, real write paths. */
@TestPropertySource(properties = "activity.events.domain-outbox.enabled=true")
class DomainOutboxIntegrationTests extends AbstractIntegrationTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired GroupEventService eventService;
    @Autowired EventRegistrationService registrationService;
    @Autowired RegistrationFulfillmentService fulfillment;
    @Autowired GroupEventRegistrationConsumer consumer;
    @Autowired GroupEventSeatStore seatStore;
    @Autowired StringRedisTemplate redis;
    @Autowired JdbcTemplate jdbc;
    @Autowired PlatformTransactionManager txManager;
    @Autowired DomainOutboxRecorder recorder;
    @Autowired DomainOutboxMaintenance maintenance;
    @Autowired EventRegistrationRepository registrations;
    @Autowired GroupEventRepository events;
    @Autowired MeterRegistry meters;

    @BeforeEach
    void clean() {
        MDC.remove(DomainOutboxRecorder.CORRELATION_MDC_KEY);
        jdbc.update("DELETE FROM registration_domain_outbox");
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    @AfterEach
    void mdc() {
        MDC.remove(DomainOutboxRecorder.CORRELATION_MDC_KEY);
    }

    private GroupEvent newEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));
    }

    private double committed(String type) {
        var counter = meters.find("otc.events.outbox.committed").tag("type", type).counter();
        return counter == null ? 0 : counter.count();
    }

    private long outboxRows() {
        return jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class);
    }

    private UUID registrationId(UUID eventId, String subject) {
        return jdbc.queryForObject(
                "SELECT id FROM event_registrations WHERE event_id = ? AND participant_subject = ? ORDER BY created_at DESC LIMIT 1",
                UUID.class, eventId, subject);
    }

    @Test
    void aConfirmedRegistrationWritesExactlyOneRegistrationConfirmedRowAtomically() throws Exception {
        double before = committed("RegistrationConfirmed");
        GroupEvent event = newEvent();
        MDC.put(DomainOutboxRecorder.CORRELATION_MDC_KEY, "corr-42");
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);

        UUID registrationId = registrationId(event.getId(), "user-a");
        assertEquals(1, outboxRows());
        Map<String, Object> row = jdbc.queryForMap("SELECT * FROM registration_domain_outbox");
        assertEquals("Registration", row.get("aggregatetype"));
        assertEquals(registrationId.toString(), row.get("aggregateid"));
        assertEquals("RegistrationConfirmed", row.get("type"));
        assertEquals(1L, row.get("aggregate_version"));
        assertEquals(1, row.get("schema_version"));
        assertEquals("corr-42", row.get("correlation_id"));
        assertEquals(null, row.get("causation_id"));

        // The payload column is the whole envelope of section 4.5, identical to the columns.
        JsonNode envelope = JSON.readTree(jdbc.queryForObject("SELECT payload::text FROM registration_domain_outbox", String.class));
        assertEquals(row.get("id").toString(), envelope.get("eventId").stringValue());
        assertEquals("RegistrationConfirmed", envelope.get("eventType").stringValue());
        assertEquals("Registration", envelope.get("aggregateType").stringValue());
        assertEquals(registrationId.toString(), envelope.get("aggregateId").stringValue());
        assertEquals(1, envelope.get("aggregateVersion").intValue());
        assertEquals(1, envelope.get("schemaVersion").intValue());
        assertEquals("corr-42", envelope.get("correlationId").stringValue());
        assertTrue(envelope.has("causationId") && envelope.get("causationId").isNull());
        assertEquals(jdbc.queryForObject("SELECT occurred_at FROM registration_domain_outbox", OffsetDateTime.class).toInstant(),
                Instant.parse(envelope.get("occurredAt").stringValue()));
        JsonNode payload = envelope.get("payload");
        assertEquals(registrationId.toString(), payload.get("registrationId").stringValue());
        assertEquals(event.getId().toString(), payload.get("groupEventId").stringValue());
        assertEquals("user-a", payload.get("participantRef").stringValue());
        assertEquals("CONFIRMED", payload.get("status").stringValue());
        assertEquals(10, envelope.size(), "exactly the contracted fields: eventId, eventType, aggregateType, aggregateId, "
                + "aggregateVersion, occurredAt, schemaVersion, correlationId, causationId, payload");
        assertEquals(4, payload.size());
        assertEquals(before + 1, committed("RegistrationConfirmed"), "counted after the commit");
    }

    @Test
    void withoutACorrelationIdInTheMdcANewUuidIsUsed() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        String correlation = jdbc.queryForObject("SELECT correlation_id FROM registration_domain_outbox", String.class);
        assertDoesNotThrow(() -> UUID.fromString(correlation));
    }

    @Test
    void theRollbackBranchWritesNothing() {
        double insertFailures = counter("otc.events.outbox.insert.failures");
        GroupEvent event = newEvent();
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        jdbc.update("UPDATE group_events SET seats_taken = capacity WHERE id = ?", event.getId());   // Postgres says full

        assertThrows(EventRegistrationException.class, () -> fulfillment.fulfill(event.getId(), "user-a"));

        assertEquals(0, outboxRows());
        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class));
        assertEquals(insertFailures, counter("otc.events.outbox.insert.failures"));
    }

    @Test
    void compensationAfterAFullEventNeverPublishesAConfirmation() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        jdbc.update("UPDATE group_events SET seats_taken = capacity WHERE id = ?", event.getId());

        RegistrationStreamTestSupport.pollOnce(consumer);                       // fulfillment fails with FULL, the consumer compensates

        assertEquals("FAILED", jdbc.queryForObject("SELECT status FROM event_registrations", String.class));
        assertEquals(0, outboxRows());
    }

    @Test
    void recordingAFailureWritesNoDomainEvent() {
        GroupEvent event = newEvent();
        assertEquals(RegistrationFulfillmentService.FailureRecord.RECORDED,
                fulfillment.recordFailure(event.getId(), "user-a", RegistrationFailureReason.PROCESSING_FAILED));
        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM event_registrations WHERE status = 'FAILED'", Long.class));
        assertEquals(0, outboxRows());
    }

    @Test
    void alreadyActiveAndNotAdmittedWriteNothing() {
        GroupEvent event = newEvent();
        assertEquals(Fulfillment.NOT_ADMITTED, fulfillment.fulfill(event.getId(), "user-a"));
        assertEquals(0, outboxRows());

        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        assertEquals(Fulfillment.CONFIRMED, fulfillment.fulfill(event.getId(), "user-a"));
        assertEquals(1, outboxRows());

        assertEquals(Fulfillment.ALREADY_ACTIVE, fulfillment.fulfill(event.getId(), "user-a"));
        assertEquals(1, outboxRows());
    }

    @Test
    void aRedeliveredWorkItemYieldsNoSecondLogicalEvent() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        assertEquals(1, outboxRows());

        // The same work item is delivered again (a reclaimed pending entry, a duplicate add).
        RegistrationStreamTestSupport.addWorkItem(redis, seatStore, event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);

        assertEquals(1, outboxRows());
        assertEquals(1, jdbc.queryForObject("SELECT seats_taken FROM group_events WHERE id = ?", Integer.class, event.getId()));
    }

    @Test
    void aCancellationWritesRegistrationCancelledWithVersionTwoOnlyOnARealTransition() throws Exception {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        UUID registrationId = registrationId(event.getId(), "user-a");
        double before = committed("RegistrationCancelled");

        // Nothing to cancel: no event.
        assertFalse(registrationService.cancel(event.getId(), "nobody"));
        assertEquals(1, outboxRows());

        assertTrue(registrationService.cancel(event.getId(), "user-a"));
        assertEquals(2, outboxRows());
        Map<String, Object> row = jdbc.queryForMap(
                "SELECT * FROM registration_domain_outbox WHERE type = 'RegistrationCancelled'");
        assertEquals(registrationId.toString(), row.get("aggregateid"));
        assertEquals(2L, row.get("aggregate_version"));
        JsonNode envelope = JSON.readTree(jdbc.queryForObject(
                "SELECT payload::text FROM registration_domain_outbox WHERE type = 'RegistrationCancelled'", String.class));
        assertEquals("CANCELLED", envelope.get("payload").get("status").stringValue());
        assertEquals(registrationId.toString(), envelope.get("payload").get("registrationId").stringValue());
        assertEquals(2, envelope.get("aggregateVersion").intValue());
        assertEquals(before + 1, committed("RegistrationCancelled"));

        // A second cancel is not a transition.
        assertFalse(registrationService.cancel(event.getId(), "user-a"));
        assertEquals(2, outboxRows());
    }

    @Test
    void aFailedSeatReleaseRollsBackTheCancellationAndItsEvent() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        jdbc.update("UPDATE group_events SET seats_taken = 0 WHERE id = ?", event.getId());

        assertThrows(IllegalStateException.class, () -> registrationService.cancel(event.getId(), "user-a"));

        assertEquals(1, outboxRows(), "only the confirmation remains");
        assertEquals("CONFIRMED", jdbc.queryForObject("SELECT status FROM event_registrations", String.class));
    }

    @Test
    void aCancelledParticipantWhoJoinsAgainGetsANewAggregate() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        UUID first = registrationId(event.getId(), "user-a");
        assertTrue(registrationService.cancel(event.getId(), "user-a"));
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        UUID second = registrationId(event.getId(), "user-a");

        assertTrue(!first.equals(second));
        List<String> rows = jdbc.queryForList(
                "SELECT type || ':' || aggregateid || ':' || aggregate_version FROM registration_domain_outbox ORDER BY created_at, aggregate_version",
                String.class);
        assertEquals(3, rows.size());
        assertTrue(rows.contains("RegistrationConfirmed:" + first + ":1"));
        assertTrue(rows.contains("RegistrationCancelled:" + first + ":2"));
        assertTrue(rows.contains("RegistrationConfirmed:" + second + ":1"));
    }

    // ---- the insert joins the ambient transaction ---------------------------------------------

    @Test
    void theOutboxInsertJoinsTheAmbientTransaction() {
        TransactionTemplate tx = new TransactionTemplate(txManager);
        UUID rolledBack = UUID.randomUUID();
        tx.executeWithoutResult(status -> {
            recorder.recordConfirmed(rolledBack, UUID.randomUUID(), "user-x");
            assertEquals(1, outboxRows(), "visible inside the transaction that wrote it... ");
            status.setRollbackOnly();
        });
        assertEquals(0, outboxRows(), "...and gone when that transaction rolled back");

        double before = committed("RegistrationConfirmed");
        UUID committedId = UUID.randomUUID();
        tx.executeWithoutResult(status -> recorder.recordConfirmed(committedId, UUID.randomUUID(), "user-x"));
        assertEquals(1, outboxRows());
        assertEquals(before + 1, committed("RegistrationConfirmed"));
    }

    @Test
    void aRolledBackTransactionDoesNotMoveTheCommittedCounter() {
        double before = committed("RegistrationConfirmed");
        new TransactionTemplate(txManager).executeWithoutResult(status -> {
            recorder.recordConfirmed(UUID.randomUUID(), UUID.randomUUID(), "user-x");
            status.setRollbackOnly();
        });
        assertEquals(before, committed("RegistrationConfirmed"));
    }

    @Test
    void anOutboxWriteOutsideATransactionIsRefused() {
        assertThrows(IllegalStateException.class,
                () -> recorder.recordConfirmed(UUID.randomUUID(), UUID.randomUUID(), "user-x"));
        assertEquals(0, outboxRows());
    }

    @Test
    void aUniqueViolationOnTheTransitionIsNotSwallowedAndFailsTheWholeTransaction() {
        UUID registrationId = UUID.randomUUID();
        double failures = counter("otc.events.outbox.insert.failures");
        TransactionTemplate tx = new TransactionTemplate(txManager);
        tx.executeWithoutResult(status -> recorder.recordConfirmed(registrationId, UUID.randomUUID(), "user-x"));
        assertEquals(1, outboxRows());

        // The same transition recorded again (a bug, since the callers' guards prevent it): it surfaces.
        assertThrows(DataIntegrityViolationException.class, () -> tx.executeWithoutResult(status -> {
            jdbc.update("UPDATE group_events SET title = title WHERE false");     // some other work in the same transaction
            recorder.recordConfirmed(registrationId, UUID.randomUUID(), "user-x");
        }));

        assertEquals(1, outboxRows(), "no second logical event");
        assertEquals(failures + 1, counter("otc.events.outbox.insert.failures"));
    }

    // ---- retention ----------------------------------------------------------------------------

    @Test
    void retentionDeletesOnlyOldRowsInBoundedBatches() {
        for (int i = 0; i < 7; i++) {
            insertRow("old-" + i, "now() - interval '25 hours'");
        }
        insertRow("fresh-1", "now()");
        insertRow("fresh-2", "now() - interval '23 hours'");
        double deleted = counter("otc.events.outbox.cleanup.deleted");

        int removed = maintenance.cleanupOnce();       // batch size is 500 here; the loop stops after a short batch

        assertEquals(7, removed);
        assertEquals(2, outboxRows());
        assertEquals(List.of("fresh-1", "fresh-2"), jdbc.queryForList(
                "SELECT aggregateid FROM registration_domain_outbox ORDER BY aggregateid", String.class));
        assertEquals(deleted + 7, counter("otc.events.outbox.cleanup.deleted"));
    }

    @Test
    void cleanupWorksInSeveralBatchesWhenThereAreMoreExpiredRowsThanOneBatch() {
        DomainOutboxMaintenance small = new DomainOutboxMaintenance(jdbc,
                DomainOutboxProperties.enabledWith(java.time.Duration.ofHours(24), 3), new DomainOutboxMetrics(
                new io.micrometer.core.instrument.simple.SimpleMeterRegistry(),
                DomainOutboxProperties.enabledWith(java.time.Duration.ofHours(24), 3), java.time.Clock.systemUTC()));
        for (int i = 0; i < 8; i++) {
            insertRow("old-" + i, "now() - interval '2 days'");
        }
        insertRow("fresh", "now()");

        assertEquals(8, small.cleanupOnce());
        assertEquals(1, outboxRows());
    }

    @Test
    void theTableGaugesComeFromOnePeriodicQuery() {
        insertRow("a", "now() - interval '2 hours'");
        insertRow("b", "now()");
        maintenance.refreshStats();
        assertEquals(2.0, meters.get("otc.events.outbox.rows").gauge().value());
        double age = meters.get("otc.events.outbox.oldest.age.seconds").gauge().value();
        assertTrue(age >= 7190 && age < 7300, "about two hours, was " + age);
    }

    private double counter(String name) {
        var counter = meters.find(name).counter();
        return counter == null ? 0 : counter.count();
    }

    private void insertRow(String aggregateId, String createdAtSql) {
        jdbc.update("INSERT INTO registration_domain_outbox (id, aggregatetype, aggregateid, type, payload, aggregate_version, "
                + "schema_version, occurred_at, created_at) VALUES (?, 'Registration', ?, 'RegistrationConfirmed', '{}'::jsonb, 1, 1, now(), "
                + createdAtSql + ")", UUID.randomUUID(), aggregateId);
    }
}
