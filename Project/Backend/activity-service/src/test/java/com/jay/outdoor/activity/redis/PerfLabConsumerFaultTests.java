package com.jay.outdoor.activity.redis;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.perflab.ConsumerFaultMode;
import com.jay.outdoor.activity.perflab.PerfLabFaultSwitch;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

/** The test-only fault switch applied to the real consumer, Redis stream and Postgres. */
@TestPropertySource(properties = {
        "activity.perf-lab.enabled=true",
        "activity.perf-lab.key=lab-secret-key"
})
class PerfLabConsumerFaultTests extends AbstractIntegrationTest {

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
    GroupEventStreamMetrics streamMetrics;

    @Autowired
    PerfLabFaultSwitch faults;

    @BeforeEach
    void clean() {
        faults.set(ConsumerFaultMode.NONE);
        registrations.deleteAll();
        events.deleteAll();
        redis.delete(seatStore.deadLetterKey());
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
        properties.setMinIdle(Duration.ZERO);
    }

    @AfterEach
    void restore() {
        faults.set(ConsumerFaultMode.NONE);
        properties.setMinIdle(Duration.ZERO);
    }

    private GroupEvent newEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));
    }

    private int confirmed(GroupEvent event) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM event_registrations WHERE event_id = ? AND status = 'CONFIRMED'",
                Integer.class, event.getId());
    }

    private long pending() {
        return redis.opsForStream().pending(seatStore.streamKey(), GroupEventRegistrationConsumer.GROUP)
                .getTotalPendingMessages();
    }

    @Test
    void pausedBeforeReadAccumulatesLagAndRecoversWithoutLoss() {
        GroupEvent event = newEvent();
        faults.set(ConsumerFaultMode.PAUSED_BEFORE_READ);
        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-b");
        registrationService.join(event.getId(), "user-c");

        consumer.pollOnce();
        consumer.pollOnce();

        assertEquals(0, confirmed(event));
        assertEquals(0L, pending(), "nothing was read");
        assertEquals(3L, redis.opsForStream().size(seatStore.streamKey()));
        assertEquals(3L, lag(), "all three entries are unread lag");
        assertEquals(9L, seatStore.getRemainingSeats(event.getId()), "admission is unaffected: seats consumed");

        faults.set(ConsumerFaultMode.NONE);
        consumer.pollOnce();

        assertEquals(3, confirmed(event));
        assertEquals(0L, lag());
        assertEquals(0L, pending());
        assertEquals(9L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void stopAfterReadLeavesEntriesPendingAndRecoveryCompletesThemExactlyOnce() {
        GroupEvent event = newEvent();
        double reclaimedBefore = meters.get("groupevent.fulfillment.reclaimed").counter().count();
        faults.set(ConsumerFaultMode.STOP_AFTER_READ);
        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-b");

        consumer.pollOnce();

        assertEquals(0, confirmed(event), "read but not processed");
        assertEquals(2L, pending());
        assertEquals(0L, lag(), "delivered to the group, so no longer lag");
        var pendingMessages = redis.opsForStream().pending(seatStore.streamKey(),
                GroupEventRegistrationConsumer.GROUP, Range.unbounded(), 10);
        assertEquals(2, pendingMessages.size());
        pendingMessages.forEach(m -> assertEquals(1L, m.getTotalDeliveryCount()));
        assertEquals(2d, meters.get("groupevent.stream.pending").gauge().value());

        consumer.pollOnce();   // still faulty: no recovery either
        assertEquals(2L, pending());
        assertEquals(0, confirmed(event));

        faults.set(ConsumerFaultMode.NONE);
        consumer.pollOnce();   // min-idle is 0 in tests: XCLAIM recovery

        assertEquals(2, confirmed(event));
        assertEquals(0L, pending());
        assertEquals(10L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(2, jdbc.queryForObject("SELECT COUNT(*) FROM event_registrations WHERE event_id = ?",
                Integer.class, event.getId()), "no duplicate registration");
        assertEquals(2, jdbc.queryForObject("SELECT seats_taken FROM group_events WHERE id = ?",
                Integer.class, event.getId()));
        assertEquals(reclaimedBefore + 2, meters.get("groupevent.fulfillment.reclaimed").counter().count());
    }

    /** The exported lag gauge, forced to re-read Redis so the test ignores the 1 s cache. */
    private long lag() {
        streamMetrics.refreshNow();
        return (long) meters.get("groupevent.stream.lag").gauge().value();
    }
}
