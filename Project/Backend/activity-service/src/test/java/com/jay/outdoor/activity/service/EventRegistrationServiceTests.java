package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.dto.CreateGroupEventRequest;
import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.dto.MyRegistrationStatusResponse;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.*;

import static org.junit.jupiter.api.Assertions.*;

public class EventRegistrationServiceTests extends AbstractIntegrationTest {
    private static final UUID TRAIL_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final int CAPACITY = 10;
    private enum OutcomeType {
        QUEUED, FULL, OTHER
    }

    private record JoinOutcome(OutcomeType type, String error, EventRegistration eventRegistration) {}

    @Autowired
    private GroupEventService groupEventService;

    @Autowired
    private EventRegistrationService eventRegistrationService;

    @Autowired
    private GroupEventRepository groupEventRepository;

    @Autowired
    private EventRegistrationRepository eventRegistrationRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @Autowired
    private GroupEventSeatStore seatStore;

    @Autowired
    private GroupEventRegistrationConsumer consumer;

    @Autowired
    private StringRedisTemplate redis;

    @BeforeEach
    void clearEvents() {
        eventRegistrationRepository.deleteAll();
        groupEventRepository.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    private void drain() {
        RegistrationStreamTestSupport.pollOnce(consumer);
    }

    @Test
    void sameUserJoinEventTwice() {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        MyRegistrationStatusResponse first = eventRegistrationService.join(event.getId(), "user-a");
        assertEquals(MyRegistrationStatusResponse.Status.QUEUED, first.status());
        assertEquals(0, eventRegistrationRepository.count());
        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                eventRegistrationService.join(event.getId(), "user-a").status());
        drain();
        MyRegistrationStatusResponse second = eventRegistrationService.join(event.getId(), "user-a");
        Integer seatsTaken = jdbcTemplate.queryForObject(
                "SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class,
                event.getId()
        );

        assertEquals(MyRegistrationStatusResponse.Status.CONFIRMED, second.status());
        assertNotNull(second.registration().id());
        assertEquals(1, seatsTaken);
        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(1L, redis.opsForSet().size(admittedKey(event.getId())));
    }

    @Test
    void joinGroupEventSuccess() {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));

        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                eventRegistrationService.join(event.getId(), "user-a").status());
        assertEquals(0, eventRegistrationRepository.count());
        drain();
        RegistrationStatus status = jdbcTemplate.queryForObject(
                "SELECT status FROM event_registrations WHERE event_id = ? and participant_subject = ? ",
                RegistrationStatus.class,
                event.getId(),
                "user-a"
        );
        assertEquals(RegistrationStatus.CONFIRMED, status);

        Integer seatsTaken = jdbcTemplate.queryForObject(
                "SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class,
                event.getId()
        );

        assertEquals(1, seatsTaken);
        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertTrue(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void lastSeatRegistration() {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        jdbcTemplate.update(
                "update group_events set seats_taken = ? where id = ?",
                CAPACITY-1,
                event.getId()
        );
        seatStore.setRemainingSeats(event.getId(), 1);

        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                eventRegistrationService.join(event.getId(), "user-a").status());

        EventRegistrationException exception = assertThrows(
                EventRegistrationException.class,
                () -> eventRegistrationService.join(event.getId(), "user-b")
        );
        assertEquals(EventJoinReason.FULL, exception.getReason());
        drain();

        Integer rows = jdbcTemplate.queryForObject(
                "select count(*) from event_registrations where event_id = ? and participant_subject = ? ",
                Integer.class,
                event.getId(),
                "user-b"
        );
        assertEquals(0, rows);

        Integer seatsTaken = jdbcTemplate.queryForObject(
                "SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class,
                event.getId()
        );
        assertEquals(CAPACITY, seatsTaken);
        assertEquals(0L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(1L, redis.opsForSet().size(admittedKey(event.getId())));
    }

    @Test
    void registerNonExistingEvent() {
        UUID missingEventId = UUID.randomUUID();

        assertThrows(
                EventNotFoundException.class,
                () -> eventRegistrationService.join(missingEventId, "user-a")
        );
    }

    @Test
    void existingEventWithMissingCounterIsNotReady() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        redis.delete("groupevent:" + event.getId() + ":seats");

        assertThrows(SeatCounterNotReadyException.class,
                () -> eventRegistrationService.join(event.getId(), "user-a"));
        assertEquals(0, eventRegistrationRepository.count());
    }

    @Test
    void joiningCompletedEventReturnsClosed() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        jdbcTemplate.update("UPDATE group_events SET status = 'COMPLETED' WHERE id = ?", event.getId());
        // Eligibility is decided from the Redis event meta; a status change must refresh it.
        groupEventService.syncAdmissionMeta(event.getId());

        EventRegistrationException exception = assertThrows(EventRegistrationException.class,
                () -> eventRegistrationService.join(event.getId(), "user-a"));
        assertEquals(EventJoinReason.CLOSED, exception.getReason());
        assertEquals(0, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM event_registrations WHERE event_id = ?", Integer.class, event.getId()));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
        assertFalse(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void closedRegistrationWindowRestoresRedisSeat() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        jdbcTemplate.update("UPDATE group_events SET registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(1)), event.getId());
        groupEventService.syncAdmissionMeta(event.getId());

        EventRegistrationException failure = assertThrows(EventRegistrationException.class,
                () -> eventRegistrationService.join(event.getId(), "user-a"));

        assertEquals(EventJoinReason.CLOSED, failure.getReason());
        assertEquals(0, eventRegistrationRepository.count());
        assertEquals(0, seatsTaken(event.getId()));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
        assertFalse(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void joiningCancelledEventReturnsCancelledWithoutRegistration() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        jdbcTemplate.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());
        // Eligibility is decided from the Redis event meta; a status change must refresh it.
        groupEventService.syncAdmissionMeta(event.getId());

        EventRegistrationException exception = assertThrows(EventRegistrationException.class,
                () -> eventRegistrationService.join(event.getId(), "user-a"));
        assertEquals(EventJoinReason.CANCELLED, exception.getReason());
        assertEquals(0, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM event_registrations WHERE event_id = ?", Integer.class, event.getId()));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
        assertFalse(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void cancelReleasesOneSeatAndMarksRegistrationCancelled() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        eventRegistrationService.join(event.getId(), "user-a");
        drain();

        assertTrue(eventRegistrationService.cancel(event.getId(), "user-a"));
        assertEquals("CANCELLED", jdbcTemplate.queryForObject(
                "SELECT status FROM event_registrations WHERE event_id = ? AND participant_subject = ?",
                String.class, event.getId(), "user-a"));
        assertEquals(0, seatsTaken(event.getId()));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
        assertFalse(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void cancellingTwiceDoesNotReleaseTwoSeats() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        eventRegistrationService.join(event.getId(), "user-a");
        drain();

        assertTrue(eventRegistrationService.cancel(event.getId(), "user-a"));
        assertFalse(eventRegistrationService.cancel(event.getId(), "user-a"));
        assertEquals(0, seatsTaken(event.getId()));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void failingToReleaseSeatRollsBackCancellation() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        eventRegistrationService.join(event.getId(), "user-a");
        drain();
        jdbcTemplate.update("UPDATE group_events SET seats_taken = 0 WHERE id = ?", event.getId());

        assertThrows(IllegalStateException.class, () -> eventRegistrationService.cancel(event.getId(), "user-a"));
        assertEquals("CONFIRMED", jdbcTemplate.queryForObject(
                "SELECT status FROM event_registrations WHERE event_id = ? AND participant_subject = ?",
                String.class, event.getId(), "user-a"));
        assertEquals(0, seatsTaken(event.getId()));
        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertTrue(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
    }

    @Test
    void cancelledUserCanJoinAgain() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        eventRegistrationService.join(event.getId(), "user-a");
        drain();
        UUID oldId = eventRegistrationService.getMyRegistrationStatus(event.getId(), "user-a").registration().id();
        assertTrue(eventRegistrationService.cancel(event.getId(), "user-a"));
        assertEquals(CAPACITY, seatStore.getRemainingSeats(event.getId()));
        assertFalse(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));

        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                eventRegistrationService.join(event.getId(), "user-a").status());
        drain();
        UUID newId = eventRegistrationService.getMyRegistrationStatus(event.getId(), "user-a").registration().id();
        assertNotEquals(oldId, newId);
        assertEquals(1, seatsTaken(event.getId()));
        assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
        assertTrue(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));
        assertEquals(2, jdbcTemplate.queryForObject(
                "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND participant_subject = ?",
                Integer.class, event.getId(), "user-a"));
    }

    @Test
    void concurrentCancelsReleaseExactlyOneSeat() throws Exception {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS)));
        eventRegistrationService.join(event.getId(), "user-a");
        drain();
        CountDownLatch gate = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(20);
        List<Future<Boolean>> futures = new ArrayList<>();
        try {
            for (int i = 0; i < 20; i++) {
                futures.add(pool.submit(() -> {
                    gate.await();
                    return eventRegistrationService.cancel(event.getId(), "user-a");
                }));
            }
            gate.countDown();
            int released = 0;
            for (Future<Boolean> future : futures) {
                if (future.get(30, TimeUnit.SECONDS)) released++;
            }
            assertEquals(1, released);
            assertEquals(0, seatsTaken(event.getId()));
            assertEquals("CANCELLED", jdbcTemplate.queryForObject(
                    "SELECT status FROM event_registrations WHERE event_id = ? AND participant_subject = ?",
                    String.class, event.getId(), "user-a"));
            assertEquals(1, jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM event_registrations WHERE event_id = ?", Integer.class, event.getId()));
        } finally {
            gate.countDown();
            pool.shutdownNow();
        }
    }

    private int seatsTaken(UUID eventId) {
        return jdbcTemplate.queryForObject("SELECT seats_taken FROM group_events WHERE id = ?", Integer.class, eventId);
    }

    @Test
    void sameUserJoiningConcurrentlyCreatesOneRegistration() throws ExecutionException, InterruptedException, TimeoutException {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        CountDownLatch countDownLatch = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(20);
        List<Future<JoinOutcome>> futures = new ArrayList<>();

        try {
            for (int i = 0; i < 20; i++) {
                Future<JoinOutcome> cur = pool.submit(() -> {
                    try {
                        countDownLatch.await();
                        MyRegistrationStatusResponse result = eventRegistrationService.join(event.getId(), "user-a");
                        return new JoinOutcome(result.status() == MyRegistrationStatusResponse.Status.QUEUED
                                ? OutcomeType.QUEUED : OutcomeType.OTHER, null, null);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return new JoinOutcome(OutcomeType.OTHER, e.toString(), null);
                    } catch (RuntimeException e) {
                        return new JoinOutcome(OutcomeType.OTHER, e.toString(), null);
                    }
                });
                futures.add(cur);
            }

            countDownLatch.countDown();

            int queued = 0;
            List<String> unexpected = new ArrayList<>();
            for (Future<JoinOutcome> future : futures) {
                JoinOutcome outcome = future.get(30, TimeUnit.SECONDS);
                switch (outcome.type()) {
                    case QUEUED -> queued++;
                    case FULL, OTHER -> unexpected.add(outcome.error() == null ? outcome.type().name() : outcome.error());
                }
            }

            assertTrue(unexpected.isEmpty(), "Unexpected outcomes: " + unexpected);
            assertEquals(20, queued);
            assertEquals(0, eventRegistrationRepository.count());
            drain();

            Integer rows = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND participant_subject = ? AND status = 'CONFIRMED'",
                    Integer.class,
                    event.getId(),
                    "user-a"
            );
            assertEquals(1, rows);

            Integer seatsTaken = jdbcTemplate.queryForObject(
                    "SELECT seats_taken FROM group_events WHERE id = ?",
                    Integer.class,
                    event.getId()
            );
            assertEquals(1, seatsTaken);
            assertEquals(CAPACITY - 1L, seatStore.getRemainingSeats(event.getId()));
            assertEquals(1L, redis.opsForSet().size(admittedKey(event.getId())));
            assertTrue(Boolean.TRUE.equals(redis.opsForSet().isMember(admittedKey(event.getId()), "user-a")));

        } finally {
            countDownLatch.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentUsersCannotExceedEventCapacity() throws ExecutionException, InterruptedException, TimeoutException {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        CountDownLatch countDownLatch = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(200);
        List<Future<JoinOutcome>> futures = new ArrayList<>();

        try {
            for (int i = 0; i < 200; i++) {
                String curUser = "user-" + i;
                Future<JoinOutcome> cur = pool.submit(() -> {
                    try {
                        countDownLatch.await();

                        MyRegistrationStatusResponse result =
                                eventRegistrationService.join(event.getId(), curUser);

                        return result.status() == MyRegistrationStatusResponse.Status.QUEUED
                                ? new JoinOutcome(OutcomeType.QUEUED, null, null)
                                : new JoinOutcome(OutcomeType.OTHER, "Unexpected response status", null);

                    } catch (EventRegistrationException e) {
                        if (e.getReason() == EventJoinReason.FULL) {
                            return new JoinOutcome(OutcomeType.FULL, null, null);
                        }
                        return new JoinOutcome(OutcomeType.OTHER, e.getClass().getSimpleName()
                                + ": " + e.getReason(), null);

                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        return new JoinOutcome(OutcomeType.OTHER, e.getClass().getSimpleName(), null);

                    } catch (Exception e) {
                        return new JoinOutcome(OutcomeType.OTHER, e.getClass().getSimpleName(), null);
                    }
                });
                futures.add(cur);
            }

            int queued = 0, full = 0, otherEx = 0;
            List<String> otherErrors = new ArrayList<>();
            countDownLatch.countDown();

            for (Future<JoinOutcome> future : futures) {
                JoinOutcome joinOutcome = future.get(30, TimeUnit.SECONDS);
                switch (joinOutcome.type()) {
                    case QUEUED -> queued++;
                    case FULL -> full++;
                    case OTHER -> {
                        otherEx++;
                        otherErrors.add(joinOutcome.error());
                    }
                }
            }

            assertEquals(0, otherEx, "Unexpected outcomes: " + otherErrors);
            assertEquals(CAPACITY, queued);
            assertEquals(200 - CAPACITY, full);
            assertEquals(0, eventRegistrationRepository.count());
            drain();

            Integer totalRows = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM event_registrations WHERE event_id = ?",
                    Integer.class,
                    event.getId()
            );
            assertEquals(CAPACITY, totalRows);

            Integer confirmed = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = ?",
                    Integer.class,
                    event.getId(),
                    RegistrationStatus.CONFIRMED.name()
            );
            assertEquals(CAPACITY, confirmed);

            Integer pending = jdbcTemplate.queryForObject(
                    "SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = ?",
                    Integer.class,
                    event.getId(),
                    RegistrationStatus.PENDING.name()
            );
            assertEquals(0, pending);

            Integer seatsTaken = jdbcTemplate.queryForObject(
                    "SELECT seats_taken FROM group_events WHERE id = ?",
                    Integer.class,
                    event.getId()
            );
            assertEquals(CAPACITY, seatsTaken);
            assertEquals(0L, seatStore.getRemainingSeats(event.getId()));
            assertEquals(CAPACITY, redis.opsForSet().size(admittedKey(event.getId())));

        } finally {
            countDownLatch.countDown();
            pool.shutdownNow();
        }
    }

    private static CreateGroupEventRequest command(Instant start) {
        return com.jay.outdoor.activity.support.GroupEventTestRequests.command(start, CAPACITY, 24);
    }

    private static String admittedKey(UUID eventId) {
        return "groupevent:" + eventId + ":admitted";
    }
}
