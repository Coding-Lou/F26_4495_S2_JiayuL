package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventJoinReason;
import com.jay.outdoor.activity.service.EventRegistrationException;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import static com.jay.outdoor.activity.support.Eventually.await;
import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Capacity and uniqueness invariants with real concurrency between admission and fulfillment. */
class GroupEventRegistrationConcurrencyTests extends AbstractIntegrationTest {

    @Autowired
    GroupEventRegistrationConsumer consumer;
    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    GroupEventService eventService;
    @Autowired
    EventRegistrationService registrationService;
    @Autowired
    RegistrationFulfillmentService fulfillment;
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

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    private GroupEvent newEvent(int capacity) {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), capacity, 24));
    }

    private int count(String sql, Object... args) {
        return jdbc.queryForObject(sql, Integer.class, args);
    }

    private long pending() {
        return redis.opsForStream().pending(seatStore.streamKey(), GroupEventRegistrationConsumer.GROUP)
                .getTotalPendingMessages();
    }

    private GroupEventRegistrationConsumer secondConsumer() {
        return new GroupEventRegistrationConsumer(redis, fulfillment, seatStore, eventService,
                properties, meters, clock);
    }

    /** Runs the given callables at the same instant and returns when all finished. */
    private <T> List<T> concurrently(List<Callable<T>> tasks) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(tasks.size());
        CountDownLatch gate = new CountDownLatch(1);
        try {
            List<Future<T>> futures = new ArrayList<>();
            for (Callable<T> task : tasks) {
                futures.add(pool.submit(() -> {
                    gate.await();
                    return task.call();
                }));
            }
            gate.countDown();
            List<T> results = new ArrayList<>();
            for (Future<T> future : futures) {
                results.add(future.get(60, TimeUnit.SECONDS));
            }
            return results;
        } finally {
            gate.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing() throws Exception {
        GroupEvent event = newEvent(10);
        GroupEventRegistrationConsumer other = secondConsumer();
        AtomicBoolean joining = new AtomicBoolean(true);
        ExecutorService consumers = Executors.newFixedThreadPool(2);
        try {
            for (GroupEventRegistrationConsumer c : List.of(consumer, other)) {
                consumers.submit(() -> {
                    while (joining.get() || pending() > 0) {
                        c.pollOnce();
                    }
                    c.pollOnce();
                });
            }
            List<Callable<String>> joins = new ArrayList<>();
            for (int i = 0; i < 200; i++) {
                String user = "user-" + i;
                joins.add(() -> {
                    try {
                        registrationService.join(event.getId(), user);
                        return "QUEUED";
                    } catch (EventRegistrationException e) {
                        return e.getReason().name();
                    }
                });
            }
            List<String> outcomes = concurrently(joins);
            joining.set(false);
            consumers.shutdown();
            assertTrue(consumers.awaitTermination(60, TimeUnit.SECONDS));

            assertEquals(10, outcomes.stream().filter("QUEUED"::equals).count());
            assertEquals(190, outcomes.stream().filter(EventJoinReason.FULL.name()::equals).count());
        } finally {
            joining.set(false);
            consumers.shutdownNow();
        }
        consumer.pollOnce();

        assertEquals(10, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'CONFIRMED'",
                event.getId()));
        assertEquals(10, count("SELECT seats_taken FROM group_events WHERE id = ?", event.getId()));
        assertEquals(0, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status <> 'CONFIRMED'",
                event.getId()));
        assertEquals(0L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(10L, redis.opsForSet().size(seatStore.admittedKey(event.getId())));
        assertEquals(0L, pending());
    }

    @Test
    void sameUserTwentyConcurrentJoinsWithConcurrentConsumersCreateOneActiveRegistration() throws Exception {
        GroupEvent event = newEvent(10);
        AtomicBoolean joining = new AtomicBoolean(true);
        ExecutorService poller = Executors.newSingleThreadExecutor();
        try {
            poller.submit(() -> {
                while (joining.get()) {
                    consumer.pollOnce();
                }
            });
            List<Callable<String>> joins = new ArrayList<>();
            for (int i = 0; i < 20; i++) {
                joins.add(() -> registrationService.join(event.getId(), "user-a").status().name());
            }
            concurrently(joins);
        } finally {
            joining.set(false);
            poller.shutdown();
            poller.awaitTermination(30, TimeUnit.SECONDS);
        }
        consumer.pollOnce();

        assertEquals(1, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status IN "
                + "('CONFIRMED','PENDING','WAITLISTED','REVIEW')", event.getId()));
        assertEquals(1, count("SELECT seats_taken FROM group_events WHERE id = ?", event.getId()));
        assertEquals(9L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(1L, redis.opsForSet().size(seatStore.admittedKey(event.getId())));
        assertEquals(0L, pending());
    }

    @Test
    void duplicateEntriesProcessedByTwoConsumersAtOnceConfirmOnceAndReleaseNothing() throws Exception {
        GroupEvent event = newEvent(10);
        registrationService.join(event.getId(), "user-a");
        for (int i = 0; i < 9; i++) {
            redis.opsForStream().add(seatStore.streamKey(), Map.of(
                    "eventId", event.getId().toString(), "participantSubject", "user-a"));
        }
        GroupEventRegistrationConsumer other = secondConsumer();

        concurrently(List.of(
                () -> { consumer.pollOnce(); return null; },
                () -> { other.pollOnce(); return null; }));
        await("every duplicate entry is acknowledged", () -> {
            consumer.pollOnce();
            return pending() == 0;
        });

        assertEquals(1, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'CONFIRMED'",
                event.getId()));
        assertEquals(1, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ?", event.getId()));
        assertEquals(1, count("SELECT seats_taken FROM group_events WHERE id = ?", event.getId()));
        assertEquals(9L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(1L, redis.opsForSet().size(seatStore.admittedKey(event.getId())));
    }

    @Test
    void everyAdmittedUserOfACancelledEventEndsFailedAndNoSeatLeaks() throws Exception {
        GroupEvent event = newEvent(10);
        List<Callable<String>> joins = new ArrayList<>();
        for (int i = 0; i < 200; i++) {
            String user = "user-" + i;
            joins.add(() -> {
                try {
                    return registrationService.join(event.getId(), user).status().name();
                } catch (EventRegistrationException e) {
                    return e.getReason().name();
                }
            });
        }
        concurrently(joins);
        // The event is cancelled after admission (Redis meta not refreshed yet).
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());

        await("all admissions are resolved", () -> {
            consumer.pollOnce();
            return pending() == 0 && redis.opsForSet().size(seatStore.admittedKey(event.getId())) == 0;
        });

        assertEquals(10, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'FAILED' "
                + "AND failure_reason = 'CANCELLED'", event.getId()));
        assertEquals(0, count("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status <> 'FAILED'",
                event.getId()));
        assertEquals(0, count("SELECT seats_taken FROM group_events WHERE id = ?", event.getId()));
        assertEquals(10L, seatStore.getRemainingSeats(event.getId()), "no leaked seat");
        assertEquals(0L, redis.opsForSet().size(seatStore.admittedKey(event.getId())));
    }
}
