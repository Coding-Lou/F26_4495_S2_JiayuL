package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.dto.MyRegistrationStatusResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService;
import com.jay.outdoor.activity.service.SubjectFingerprint;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.connection.stream.Consumer;
import org.springframework.data.redis.connection.stream.MapRecord;
import org.springframework.data.redis.connection.stream.ReadOffset;
import org.springframework.data.redis.connection.stream.StreamOffset;
import org.springframework.data.redis.connection.stream.StreamReadOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doCallRealMethod;
import static org.mockito.Mockito.doThrow;

/**
 * Consumer reliability: pending-entry recovery, bounded retries with backoff, permanent failures,
 * dead-lettering, duplicate delivery and idempotent compensation. Every scenario ends with the
 * invariants "no leaked seat, no leaked admission, nothing left pending".
 */
@ExtendWith(OutputCaptureExtension.class)
class GroupEventRegistrationRecoveryTests extends AbstractIntegrationTest {

    private static final int CAPACITY = 12;

    @Autowired
    GroupEventRegistrationConsumer consumer;
    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    GroupEventService eventService;
    @Autowired
    EventRegistrationService registrationService;
    @Autowired
    StringRedisTemplate redis;
    @Autowired
    JdbcTemplate jdbc;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    GroupEventRepository events;
    @Autowired
    RegistrationConsumerProperties properties;
    @Autowired
    MeterRegistry meters;
    @Autowired
    Clock clock;

    @MockitoSpyBean
    RegistrationFulfillmentService fulfillment;

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        redis.delete(seatStore.deadLetterKey());
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
        properties.setMinIdle(Duration.ZERO);
        properties.setMaxAttempts(5);
    }

    @AfterEach
    void restoreProperties() {
        properties.setMinIdle(Duration.ZERO);
        properties.setMaxAttempts(5);
    }

    private GroupEvent newEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), CAPACITY, 24));
    }

    private long pending() {
        return redis.opsForStream().pending(seatStore.streamKey(), GroupEventRegistrationConsumer.GROUP)
                .getTotalPendingMessages();
    }

    private int rows(UUID eventId, String status) {
        return jdbc.queryForObject(
                "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = ?",
                Integer.class, eventId, status);
    }

    private boolean admitted(UUID eventId, String subject) {
        return Boolean.TRUE.equals(redis.opsForSet().isMember(seatStore.admittedKey(eventId), subject));
    }

    /** Delivers every unread entry to a consumer that never processes or acknowledges it. */
    private void deliverToDeadConsumer() {
        redis.<String, String>opsForStream().read(
                Consumer.from(GroupEventRegistrationConsumer.GROUP, "dead-consumer"),
                StreamReadOptions.empty().count(100),
                StreamOffset.create(seatStore.streamKey(), ReadOffset.lastConsumed()));
    }

    private void assertSettled(UUID eventId, long expectedSeats, long expectedAdmitted) {
        assertEquals(expectedSeats, seatStore.getRemainingSeats(eventId), "Redis seat counter");
        assertEquals(expectedAdmitted, redis.opsForSet().size(seatStore.admittedKey(eventId)), "admitted set");
        assertEquals(0L, pending(), "pending entries");
    }

    // ---- recovery of pending entries ---------------------------------------------------------

    @Test
    void entryDeliveredToADeadConsumerIsReclaimedAndConfirmed() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        deliverToDeadConsumer();
        assertEquals(1L, pending());
        assertEquals(0, rows(event.getId(), "CONFIRMED"));

        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    @Test
    void restartedConsumerRecoversWhatThePreviousInstanceLeftPending() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-b");
        // First instance: the database is unavailable, both entries stay pending under its name.
        doThrow(new DataAccessResourceFailureException("db down")).when(fulfillment).fulfill(any(), any());
        consumer.pollOnce();
        assertEquals(2L, pending());
        assertEquals(0, rows(event.getId(), "CONFIRMED"));
        doCallRealMethod().when(fulfillment).fulfill(any(), any());

        // "Restart": a new instance, new consumer name, same group.
        GroupEventRegistrationConsumer restarted = new GroupEventRegistrationConsumer(redis, fulfillment,
                seatStore, eventService, properties, meters, clock);
        restarted.pollOnce();

        assertEquals(2, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 2, 2);
    }

    @Test
    void entryIsNotStolenBeforeItHasBeenIdleForMinIdle() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        deliverToDeadConsumer();
        properties.setMinIdle(Duration.ofSeconds(30));

        consumer.pollOnce();

        assertEquals(0, rows(event.getId(), "CONFIRMED"));
        assertEquals(1L, pending());
        assertTrue(admitted(event.getId(), "user-a"));

        properties.setMinIdle(Duration.ZERO);
        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    @Test
    void retryBackoffGrowsWithTheDeliveryCount() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        doThrow(new DataAccessResourceFailureException("db down")).when(fulfillment).fulfill(any(), any());
        consumer.pollOnce();                       // delivery 1 fails
        properties.setMinIdle(Duration.ofSeconds(30));

        consumer.pollOnce();                       // idle < 30 s * 1: not retried yet

        org.mockito.Mockito.verify(fulfillment, org.mockito.Mockito.times(1)).fulfill(any(), any());
        assertEquals(1L, pending());
    }

    @Test
    void commitBeforeAcknowledgeIsHarmlessOnRedelivery() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        // The consumer committed the registration, then died before the XACK.
        deliverToDeadConsumer();
        fulfillment.fulfill(event.getId(), "user-a");
        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertEquals(1L, pending());

        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertEquals(1, jdbc.queryForObject("SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class, event.getId()));
        assertTrue(admitted(event.getId(), "user-a"), "the confirmed user keeps the seat");
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    @Test
    void redeliveredEntryOfAConfirmedUserNeverReleasesTheSeat() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        consumer.pollOnce();
        for (int i = 0; i < 3; i++) {
            redis.opsForStream().add(seatStore.streamKey(), Map.of(
                    "eventId", event.getId().toString(), "participantSubject", "user-a"));
            consumer.pollOnce();
        }

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    // ---- transient failures, retries, dead letters -------------------------------------------

    @Test
    void transientDatabaseFailureIsRetriedThenSucceeds() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        doThrow(new DataAccessResourceFailureException("db down"))
                .doThrow(new DataAccessResourceFailureException("db down"))
                .doCallRealMethod().when(fulfillment).fulfill(any(), any());

        consumer.pollOnce();
        assertEquals(1L, pending());
        assertTrue(admitted(event.getId(), "user-a"), "a transient failure must not release anything");
        consumer.pollOnce();
        assertEquals(1L, pending());
        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 1, 1);
        assertEquals(0L, redis.opsForStream().size(seatStore.deadLetterKey()));
    }

    @Test
    void retriesExhaustedFailTheRegistrationCompensateDeadLetterAndAcknowledge() {
        properties.setMaxAttempts(3);
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        doThrow(new DataAccessResourceFailureException("password=secret db down"))
                .when(fulfillment).fulfill(any(), any());

        consumer.pollOnce();
        consumer.pollOnce();
        assertEquals(1L, pending(), "still being retried");
        consumer.pollOnce();

        assertEquals("FAILED", jdbc.queryForObject(
                "SELECT status FROM event_registrations WHERE event_id = ? AND participant_subject = ?",
                String.class, event.getId(), "user-a"));
        assertEquals("PROCESSING_FAILED", jdbc.queryForObject(
                "SELECT failure_reason FROM event_registrations WHERE event_id = ?",
                String.class, event.getId()));
        assertFalse(admitted(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);

        List<MapRecord<String, Object, Object>> deadLetters = redis.opsForStream()
                .range(seatStore.deadLetterKey(), Range.unbounded());
        assertNotNull(deadLetters);
        assertEquals(1, deadLetters.size());
        Map<Object, Object> letter = deadLetters.getFirst().getValue();
        assertEquals(event.getId().toString(), letter.get("eventId"));
        assertEquals(SubjectFingerprint.of("user-a"), letter.get("subjectFingerprint"));
        assertEquals("3", letter.get("attempts"));
        assertEquals("DataAccessResourceFailureException", letter.get("lastErrorClass"));
        assertEquals("PROCESSING_FAILED", letter.get("reason"));
        assertFalse(letter.toString().contains("user-a"), "the raw subject must not reach the dead-letter stream");
        assertFalse(letter.toString().contains("secret"), "no exception text in the dead-letter stream");

        // The participant can try again afterwards.
        doCallRealMethod().when(fulfillment).fulfill(any(), any());
        assertEquals(MyRegistrationStatusResponse.Status.FAILED,
                registrationService.getMyRegistrationStatus(event.getId(), "user-a").status());
        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                registrationService.join(event.getId(), "user-a").status());
        consumer.pollOnce();
        assertEquals(MyRegistrationStatusResponse.Status.CONFIRMED,
                registrationService.getMyRegistrationStatus(event.getId(), "user-a").status());
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    @Test
    void exhaustedEntryStaysPendingWhileEvenTheFailureRecordCannotBeWritten() {
        properties.setMaxAttempts(1);
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        doThrow(new DataAccessResourceFailureException("db down")).when(fulfillment).fulfill(any(), any());
        doThrow(new DataAccessResourceFailureException("db down")).when(fulfillment).recordFailure(any(), any(), any());

        consumer.pollOnce();

        assertEquals(1L, pending(), "nothing may be acknowledged before the durable FAILED record exists");
        assertTrue(admitted(event.getId(), "user-a"));
        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(0L, redis.opsForStream().size(seatStore.deadLetterKey()));

        doCallRealMethod().when(fulfillment).recordFailure(any(), any(), any());
        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "FAILED"));
        assertSettled(event.getId(), CAPACITY, 0);
        assertEquals(1L, redis.opsForStream().size(seatStore.deadLetterKey()));
    }

    @Test
    void oneFailingEntryDoesNotBlockTheOthers() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-bad");
        registrationService.join(event.getId(), "user-ok-1");
        registrationService.join(event.getId(), "user-ok-2");
        doThrow(new DataAccessResourceFailureException("db down"))
                .when(fulfillment).fulfill(eq(event.getId()), eq("user-bad"));

        consumer.pollOnce();

        assertEquals(2, rows(event.getId(), "CONFIRMED"));
        assertEquals(1L, pending());
        doCallRealMethod().when(fulfillment).fulfill(any(), any());
        consumer.pollOnce();
        assertEquals(3, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 3, 3);
    }

    @Test
    void malformedEntryIsDeadLetteredAndNeverBlocksValidOnes() {
        GroupEvent event = newEvent();
        redis.opsForStream().add(seatStore.streamKey(), Map.of("eventId", "not-a-uuid", "participantSubject", "x"));
        redis.opsForStream().add(seatStore.streamKey(), Map.of("participantSubject", "no-event"));
        registrationService.join(event.getId(), "user-a");

        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertEquals(2L, redis.opsForStream().size(seatStore.deadLetterKey()));
        assertSettled(event.getId(), CAPACITY - 1, 1);
    }

    // ---- permanent business failures ---------------------------------------------------------

    @Test
    void closedWindowAtFulfillmentIsFailedWithReasonClosedAndCompensated() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        jdbc.update("UPDATE group_events SET registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(1)), event.getId());

        consumer.pollOnce();

        assertEquals("CLOSED", failureReason(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);
        assertEquals(MyRegistrationStatusResponse.Status.FAILED,
                registrationService.getMyRegistrationStatus(event.getId(), "user-a").status());
        assertEquals("CLOSED", registrationService.getMyRegistrationStatus(event.getId(), "user-a").reason());
    }

    @Test
    void notYetOpenWindowAtFulfillmentIsFailedWithReasonNotOpen() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().plus(1, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(Instant.now().plus(2, ChronoUnit.HOURS)), event.getId());

        consumer.pollOnce();

        assertEquals("NOT_OPEN", failureReason(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void fullAtFulfillmentIsFailedWithReasonFullAndCompensated() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        // Postgres says full although Redis still had a seat (for example a manual correction).
        jdbc.update("UPDATE group_events SET seats_taken = capacity WHERE id = ?", event.getId());

        consumer.pollOnce();

        assertEquals("FULL", failureReason(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void completedEventAtFulfillmentIsFailedWithReasonClosed() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        jdbc.update("UPDATE group_events SET status = 'COMPLETED' WHERE id = ?", event.getId());

        consumer.pollOnce();

        assertEquals("CLOSED", failureReason(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void unknownEventAtFulfillmentIsCompensatedAndAcknowledgedWithoutARow() {
        UUID ghost = UUID.randomUUID();
        seatStore.setEventMeta(ghost, com.jay.outdoor.activity.entity.GroupEventStatus.OPEN,
                Instant.now().minusSeconds(60), Instant.now().plusSeconds(600));
        seatStore.setRemainingSeats(ghost, 3);
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(ghost, "user-a"));

        consumer.pollOnce();

        assertEquals(0, jdbc.queryForObject("SELECT COUNT(*) FROM event_registrations WHERE event_id = ?",
                Integer.class, ghost));
        assertSettled(ghost, 3, 0);
    }

    @Test
    void repeatedFailureRefreshesTheFailedRecordInsteadOfDuplicatingIt() {
        GroupEvent event = newEvent();
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());
        for (int attempt = 0; attempt < 3; attempt++) {
            seatStore.setEventMeta(event.getId(), com.jay.outdoor.activity.entity.GroupEventStatus.OPEN,
                    Instant.now().minusSeconds(60), Instant.now().plusSeconds(600));
            assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
            consumer.pollOnce();
        }

        assertEquals(1, rows(event.getId(), "FAILED"));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    // ---- idempotent compensation -------------------------------------------------------------

    @Test
    void compensatingTheSameEntryTwiceReleasesOnlyOnce() {
        GroupEvent event = newEvent();
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        deliverToDeadConsumer();
        String entryId = redis.opsForStream().range(seatStore.streamKey(), Range.unbounded())
                .getFirst().getId().getValue();

        assertEquals(GroupEventSeatStore.Compensation.RELEASED, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, entryId));
        assertEquals(GroupEventSeatStore.Compensation.ALREADY_ACKNOWLEDGED, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, entryId));

        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void aStaleEntryCannotReleaseALaterAdmissionOfTheSameParticipant() {
        GroupEvent event = newEvent();
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        deliverToDeadConsumer();
        String staleEntry = redis.opsForStream().range(seatStore.streamKey(), Range.unbounded())
                .getFirst().getId().getValue();
        assertEquals(GroupEventSeatStore.Compensation.RELEASED, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, staleEntry));
        // The participant joins again: a new admission with a new entry.
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));

        // A replay of the old compensation must not touch the new admission.
        assertEquals(GroupEventSeatStore.Compensation.ALREADY_ACKNOWLEDGED, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, staleEntry));

        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertTrue(admitted(event.getId(), "user-a"));
    }

    @Test
    void cancelAndFailureCompensationRaceReleasesExactlyOnce() {
        GroupEvent event = newEvent();
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        deliverToDeadConsumer();
        String entryId = redis.opsForStream().range(seatStore.streamKey(), Range.unbounded())
                .getFirst().getId().getValue();

        assertTrue(seatStore.release(event.getId(), "user-a"));                       // the cancel path
        assertEquals(GroupEventSeatStore.Compensation.NOT_ADMITTED, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, entryId)); // the failure path

        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void releaseWithAMissingCounterAcknowledgesButNeverCreatesTheCounter() {
        GroupEvent event = newEvent();
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(event.getId(), "user-a"));
        deliverToDeadConsumer();
        String entryId = redis.opsForStream().range(seatStore.streamKey(), Range.unbounded())
                .getFirst().getId().getValue();
        redis.delete("groupevent:" + event.getId() + ":seats");

        assertEquals(GroupEventSeatStore.Compensation.COUNTER_MISSING, seatStore.releaseAndAcknowledge(
                event.getId(), "user-a", GroupEventRegistrationConsumer.GROUP, entryId));

        assertEquals(null, seatStore.getRemainingSeats(event.getId()));
        assertTrue(admitted(event.getId(), "user-a"));
        assertEquals(0L, pending());
    }

    @Test
    void logsNeverContainTheRawSubjectOrExceptionText(CapturedOutput output) {
        properties.setMaxAttempts(2);
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "raw-subject-must-not-leak");
        doThrow(new DataAccessResourceFailureException("jdbc:postgresql://secret-host password=hunter2"))
                .when(fulfillment).fulfill(any(), any());

        consumer.pollOnce();
        consumer.pollOnce();

        assertTrue(output.getAll().contains("Registration failed permanently"));
        assertFalse(output.getAll().contains("raw-subject-must-not-leak"));
        assertFalse(output.getAll().contains("hunter2"));
        assertTrue(output.getAll().contains(SubjectFingerprint.of("raw-subject-must-not-leak")));
    }

    @Test
    void cancellingAQueuedAdmissionIsANoOpThatNeverLeaksASeat() {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");

        assertFalse(registrationService.cancel(event.getId(), "user-a"), "nothing confirmed to cancel yet");
        assertTrue(admitted(event.getId(), "user-a"));
        consumer.pollOnce();

        assertEquals(1, rows(event.getId(), "CONFIRMED"));
        assertSettled(event.getId(), CAPACITY - 1, 1);
        assertTrue(registrationService.cancel(event.getId(), "user-a"));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    // ---- guard and metrics -------------------------------------------------------------------

    @Test
    void entryOfAParticipantWhoIsNoLongerAdmittedCreatesNothing() {
        GroupEvent event = newEvent();
        // An entry (for example a stale redelivery after the user cancelled) without an admission.
        redis.opsForStream().add(seatStore.streamKey(), Map.of(
                "eventId", event.getId().toString(), "participantSubject", "user-a"));

        consumer.pollOnce();

        assertEquals(0, registrations.count());
        assertEquals(0, jdbc.queryForObject("SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class, event.getId()));
        assertSettled(event.getId(), CAPACITY, 0);
    }

    @Test
    void metricsCountFulfillmentFailureCompensationAndLatency() {
        double confirmedBefore = counter("groupevent.fulfillment", "result", "confirmed");
        double failedBefore = counter("groupevent.fulfillment.failed", "reason", "cancelled");
        double appliedBefore = counter("groupevent.compensation", "result", "applied", "path", "failure");
        long latencyBefore = meters.get("groupevent.registration.latency").timer().count();
        GroupEvent ok = newEvent();
        registrationService.join(ok.getId(), "user-a");
        GroupEvent cancelled = newEvent();
        registrationService.join(cancelled.getId(), "user-b");
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", cancelled.getId());

        consumer.pollOnce();

        assertEquals(confirmedBefore + 1, counter("groupevent.fulfillment", "result", "confirmed"));
        assertEquals(failedBefore + 1, counter("groupevent.fulfillment.failed", "reason", "cancelled"));
        assertEquals(appliedBefore + 1,
                counter("groupevent.compensation", "result", "applied", "path", "failure"));
        assertEquals(latencyBefore + 1, meters.get("groupevent.registration.latency").timer().count());
    }

    private double counter(String name, String... tags) {
        var found = meters.find(name).tags(tags).counter();
        return found == null ? 0 : found.count();
    }

    private String failureReason(UUID eventId, String subject) {
        return jdbc.queryForObject(
                "SELECT failure_reason FROM event_registrations WHERE event_id = ? AND participant_subject = ? AND status = 'FAILED'",
                String.class, eventId, subject);
    }
}
