package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.service.EventJoinReason;
import com.jay.outdoor.activity.service.EventNotFoundException;
import com.jay.outdoor.activity.service.EventRegistrationException;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * P0-1: eligibility (status and registration window) is decided inside the atomic Redis admission.
 * A rejected admission must not consume a seat, join the admitted set, or reach the stream.
 */
class GroupEventAdmissionEligibilityTests extends AbstractIntegrationTest {

    private static final Instant OPENS = Instant.parse("2030-01-01T10:00:00Z");
    private static final Instant CLOSES = Instant.parse("2030-01-01T12:00:00Z");

    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    StringRedisTemplate redis;
    @Autowired
    GroupEventService eventService;
    @Autowired
    EventRegistrationService registrationService;
    @Autowired
    JdbcTemplate jdbc;

    private UUID event(GroupEventStatus status) {
        UUID eventId = UUID.randomUUID();
        seatStore.setEventMeta(eventId, status, OPENS, CLOSES);
        seatStore.setRemainingSeats(eventId, 5);
        return eventId;
    }

    private void assertNothingChanged(UUID eventId) {
        assertEquals(5L, seatStore.getRemainingSeats(eventId));
        assertEquals(0L, redis.opsForSet().size(seatStore.admittedKey(eventId)));
        assertEquals(0L, streamEntriesFor(eventId));
    }

    private long streamEntriesFor(UUID eventId) {
        var entries = redis.opsForStream().range(seatStore.streamKey(), Range.unbounded());
        return entries == null ? 0 : entries.stream()
                .filter(entry -> eventId.toString().equals(entry.getValue().get("eventId"))).count();
    }

    @Test
    void beforeOpeningIsNotOpenAndChangesNothing() {
        UUID eventId = event(GroupEventStatus.OPEN);

        assertEquals(AdmissionResult.NOT_OPEN, seatStore.admit(eventId, "user-a", OPENS.minusMillis(1)));
        assertEquals(AdmissionResult.NOT_OPEN, seatStore.admit(eventId, "user-a", OPENS.minus(3, ChronoUnit.DAYS)));
        assertNothingChanged(eventId);
    }

    @Test
    void openingInstantIsInclusive() {
        UUID eventId = event(GroupEventStatus.OPEN);

        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(eventId, "user-a", OPENS));
        assertEquals(4L, seatStore.getRemainingSeats(eventId));
    }

    @Test
    void lastMillisecondBeforeClosingIsStillOpen() {
        UUID eventId = event(GroupEventStatus.OPEN);

        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(eventId, "user-a", CLOSES.minusMillis(1)));
    }

    @Test
    void closingInstantIsExclusiveAndChangesNothing() {
        UUID eventId = event(GroupEventStatus.OPEN);

        assertEquals(AdmissionResult.CLOSED, seatStore.admit(eventId, "user-a", CLOSES));
        assertEquals(AdmissionResult.CLOSED, seatStore.admit(eventId, "user-b", CLOSES.plusSeconds(60)));
        assertNothingChanged(eventId);
    }

    @Test
    void cancelledEventIsRefusedEvenInsideTheWindow() {
        UUID eventId = event(GroupEventStatus.CANCELLED);

        assertEquals(AdmissionResult.CANCELLED, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));
        assertNothingChanged(eventId);
    }

    @Test
    void completedEventIsClosed() {
        UUID eventId = event(GroupEventStatus.COMPLETED);

        assertEquals(AdmissionResult.CLOSED, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));
        assertNothingChanged(eventId);
    }

    @Test
    void unknownStatusFailsClosed() {
        UUID eventId = event(GroupEventStatus.OPEN);
        redis.opsForHash().put(seatStore.metaKey(eventId), "status", "SOMETHING_ELSE");

        assertEquals(AdmissionResult.CLOSED, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));
        assertNothingChanged(eventId);
    }

    @Test
    void missingMetaIsReportedAndChangesNothing() {
        UUID eventId = event(GroupEventStatus.OPEN);
        redis.delete(seatStore.metaKey(eventId));

        assertEquals(AdmissionResult.META_MISSING, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));
        assertNothingChanged(eventId);
    }

    @Test
    void ineligibleEventIsReportedBeforeAMissingCounter() {
        UUID eventId = UUID.randomUUID();
        seatStore.setEventMeta(eventId, GroupEventStatus.CANCELLED, OPENS, CLOSES);

        assertEquals(AdmissionResult.CANCELLED, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));
    }

    @Test
    void alreadyAdmittedParticipantKeepsTheIdempotentAnswerAfterTheEventIsCancelled() {
        UUID eventId = event(GroupEventStatus.OPEN);
        assertEquals(AdmissionResult.ADMITTED, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(60)));

        seatStore.setEventMeta(eventId, GroupEventStatus.CANCELLED, OPENS, CLOSES);

        assertEquals(AdmissionResult.DUPLICATE, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(61)));
        assertEquals(AdmissionResult.CANCELLED, seatStore.admit(eventId, "user-b", OPENS.plusSeconds(61)));
        assertEquals(4L, seatStore.getRemainingSeats(eventId));
    }

    @Test
    void fullStillWinsOverNothingElseOnceEligible() {
        UUID eventId = UUID.randomUUID();
        seatStore.setEventMeta(eventId, GroupEventStatus.OPEN, OPENS, CLOSES);
        seatStore.setRemainingSeats(eventId, 0);

        assertEquals(AdmissionResult.FULL, seatStore.admit(eventId, "user-a", OPENS.plusSeconds(1)));
    }

    // ---- through the service (HTTP-level business errors) ----------------------------------

    private GroupEvent openEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 5, 24));
    }

    private EventJoinReason joinRefusal(UUID eventId, String subject) {
        return assertThrows(EventRegistrationException.class,
                () -> registrationService.join(eventId, subject)).getReason();
    }

    @Test
    void joinRefusesACancelledEventOnceTheMetaIsSynchronised() {
        GroupEvent event = openEvent();
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());
        eventService.syncAdmissionMeta(event.getId());

        assertEquals(EventJoinReason.CANCELLED, joinRefusal(event.getId(), "user-a"));
        assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(0L, redis.opsForSet().size(seatStore.admittedKey(event.getId())));
        assertEquals(0L, streamEntriesFor(event.getId()));
    }

    @Test
    void joinRefusesAnEventWhoseWindowHasNotOpenedOrHasClosed() {
        GroupEvent notYetOpen = openEvent();
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().plus(1, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(Instant.now().plus(5, ChronoUnit.HOURS)), notYetOpen.getId());
        eventService.syncAdmissionMeta(notYetOpen.getId());
        assertEquals(EventJoinReason.NOT_OPEN, joinRefusal(notYetOpen.getId(), "user-a"));

        GroupEvent closed = openEvent();
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minus(5, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(Instant.now().minus(1, ChronoUnit.HOURS)), closed.getId());
        eventService.syncAdmissionMeta(closed.getId());
        assertEquals(EventJoinReason.CLOSED, joinRefusal(closed.getId(), "user-a"));

        for (GroupEvent event : new GroupEvent[]{notYetOpen, closed}) {
            assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
            assertEquals(0L, streamEntriesFor(event.getId()));
        }
    }

    @Test
    void joinRefusesACompletedEvent() {
        GroupEvent event = openEvent();
        jdbc.update("UPDATE group_events SET status = 'COMPLETED' WHERE id = ?", event.getId());
        eventService.syncAdmissionMeta(event.getId());

        assertEquals(EventJoinReason.CLOSED, joinRefusal(event.getId(), "user-a"));
    }

    @Test
    void unknownEventIsNotFoundWhetherOrNotRedisKnowsIt() {
        assertThrows(EventNotFoundException.class, () -> registrationService.join(UUID.randomUUID(), "user-a"));
    }

    @Test
    void missingMetaIsLoadedFromPostgresOnTheFirstJoin() {
        GroupEvent event = openEvent();
        redis.delete(seatStore.metaKey(event.getId()));

        assertEquals("QUEUED", registrationService.join(event.getId(), "user-a").status().name());
        assertTrue(seatStore.hasEventMeta(event.getId()));
        assertEquals(4L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void lazilyLoadedMetaReflectsACancelledEvent() {
        GroupEvent event = openEvent();
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());
        redis.delete(seatStore.metaKey(event.getId()));

        assertEquals(EventJoinReason.CANCELLED, joinRefusal(event.getId(), "user-a"));
        assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void lazyLoadNeverOverwritesAnExistingMeta() {
        GroupEvent event = openEvent();
        seatStore.setEventMeta(event.getId(), GroupEventStatus.CANCELLED, OPENS, CLOSES);

        assertFalse(seatStore.loadEventMetaIfAbsent(event));
        assertEquals(EventJoinReason.CANCELLED, joinRefusal(event.getId(), "user-a"));
    }

    @Test
    void creatingAnEventLoadsItsMetaAndCounter() {
        GroupEvent event = openEvent();

        assertTrue(seatStore.hasEventMeta(event.getId()));
        assertEquals("OPEN", redis.opsForHash().get(seatStore.metaKey(event.getId()), "status"));
        assertEquals(Long.toString(event.getRegistrationOpensAt().toEpochMilli()),
                redis.opsForHash().get(seatStore.metaKey(event.getId()), "opensAt"));
        assertEquals(Long.toString(event.getRegistrationClosesAt().toEpochMilli()),
                redis.opsForHash().get(seatStore.metaKey(event.getId()), "closesAt"));
        assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
    }
}
