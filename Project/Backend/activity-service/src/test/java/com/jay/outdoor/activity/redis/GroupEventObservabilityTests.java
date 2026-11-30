package com.jay.outdoor.activity.redis;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.connection.stream.Consumer;
import org.springframework.data.redis.connection.stream.ReadOffset;
import org.springframework.data.redis.connection.stream.StreamOffset;
import org.springframework.data.redis.connection.stream.StreamReadOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Lab observability: the stream gauges (real Redis stream), the reclaimed counter, the admission
 * timer and the exported Prometheus names.
 */
class GroupEventObservabilityTests extends AbstractIntegrationTest {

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
    MockMvc mockMvc;

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        redis.delete(seatStore.deadLetterKey());
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
        properties.setMinIdle(Duration.ZERO);
    }

    @AfterEach
    void restore() {
        properties.setMinIdle(Duration.ZERO);
    }

    private GroupEvent newEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));
    }

    private double gauge(String name) {
        return meters.get(name).gauge().value();
    }

    @Test
    void streamGaugesReflectLengthLagAndDeadLetterOfARealStream() {
        GroupEvent event = newEvent();
        streamMetrics.refreshNow();
        assertEquals(0d, gauge("groupevent.stream.length"));
        assertEquals(0d, gauge("groupevent.stream.lag"));

        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-b");
        registrationService.join(event.getId(), "user-c");
        streamMetrics.refreshNow();
        assertEquals(3d, gauge("groupevent.stream.length"));
        assertEquals(3d, gauge("groupevent.stream.lag"), "nothing delivered to the group yet");

        // Deliver them to a consumer that never acknowledges: lag drops to 0, length stays.
        redis.<String, String>opsForStream().read(
                Consumer.from(GroupEventRegistrationConsumer.GROUP, "dead-consumer"),
                StreamReadOptions.empty().count(100),
                StreamOffset.create(seatStore.streamKey(), ReadOffset.lastConsumed()));
        streamMetrics.refreshNow();
        assertEquals(3d, gauge("groupevent.stream.length"));
        assertEquals(0d, gauge("groupevent.stream.lag"));

        redis.opsForStream().add(seatStore.deadLetterKey(), java.util.Map.of("reason", "TEST"));
        streamMetrics.refreshNow();
        assertEquals(1d, gauge("groupevent.stream.dlq.length"));
        redis.delete(seatStore.deadLetterKey());
    }

    @Test
    void gaugeValuesAreCachedForAboutOneSecondAndRefreshedAfterwards() {
        AtomicLong now = new AtomicLong(0);
        MeterRegistry local = new SimpleMeterRegistry();
        GroupEventStreamMetrics metrics = new GroupEventStreamMetrics(redis, seatStore, local, now::get);
        GroupEvent event = newEvent();

        double first = local.get("groupevent.stream.length").gauge().value();      // reads Redis
        registrationService.join(event.getId(), "user-a");
        assertEquals(first, local.get("groupevent.stream.length").gauge().value(), "cached within 1 s");
        now.addAndGet(GroupEventStreamMetrics.REFRESH_INTERVAL_NANOS + 1);
        assertEquals(first + 1, local.get("groupevent.stream.length").gauge().value(), "refreshed after 1 s");
        assertNotNull(metrics);
    }

    @Test
    void unknownIsNaNBeforeAnyReadAndAFailedReadKeepsThePreviousValue() {
        AtomicLong now = new AtomicLong(0);
        MeterRegistry local = new SimpleMeterRegistry();
        StringRedisTemplate broken = org.mockito.Mockito.mock(StringRedisTemplate.class);
        org.mockito.Mockito.when(broken.opsForStream()).thenThrow(new IllegalStateException("redis down"));
        GroupEventStreamMetrics neverRead = new GroupEventStreamMetrics(broken, seatStore, local, now::get);
        assertTrue(Double.isNaN(local.get("groupevent.stream.length").gauge().value()), "never read: unknown, not 0");
        assertTrue(Double.isNaN(local.get("groupevent.stream.lag").gauge().value()));
        assertTrue(Double.isNaN(local.get("groupevent.stream.dlq.length").gauge().value()));
        assertNotNull(neverRead);

        StringRedisTemplate flaky = org.mockito.Mockito.spy(redis);
        MeterRegistry local2 = new SimpleMeterRegistry();
        GroupEventStreamMetrics metrics = new GroupEventStreamMetrics(flaky, seatStore, local2, now::get);
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        metrics.refreshNow();
        assertEquals(1d, local2.get("groupevent.stream.length").gauge().value());
        assertEquals(1d, local2.get("groupevent.stream.lag").gauge().value());

        org.mockito.Mockito.doThrow(new IllegalStateException("redis down")).when(flaky).opsForStream();
        org.mockito.Mockito.doThrow(new IllegalStateException("redis down")).when(flaky).execute(
                org.mockito.ArgumentMatchers.<org.springframework.data.redis.core.script.RedisScript<Long>>any(),
                org.mockito.ArgumentMatchers.<java.util.List<String>>any(),
                org.mockito.ArgumentMatchers.<Object[]>any());
        registrationService.join(event.getId(), "user-b");
        metrics.refreshNow();

        assertEquals(1d, local2.get("groupevent.stream.length").gauge().value(), "previous value kept");
        assertEquals(1d, local2.get("groupevent.stream.lag").gauge().value(), "previous value kept");
    }

    @Test
    void reclaimedCounterCountsOnlyEntriesClaimedByTheRecoveryPath() {
        double before = meters.get("groupevent.fulfillment.reclaimed").counter().count();
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-b");

        consumer.pollOnce();   // first deliveries: confirmed, nothing reclaimed
        assertEquals(before, meters.get("groupevent.fulfillment.reclaimed").counter().count());

        registrationService.join(event.getId(), "user-c");
        redis.<String, String>opsForStream().read(
                Consumer.from(GroupEventRegistrationConsumer.GROUP, "dead-consumer"),
                StreamReadOptions.empty().count(100),
                StreamOffset.create(seatStore.streamKey(), ReadOffset.lastConsumed()));
        consumer.pollOnce();   // recovers user-c

        assertEquals(before + 1, meters.get("groupevent.fulfillment.reclaimed").counter().count());
        assertEquals(0L, redis.opsForStream().pending(seatStore.streamKey(),
                GroupEventRegistrationConsumer.GROUP).getTotalPendingMessages());
    }

    @Test
    void admissionTimerRecordsEachJoinAttempt() {
        long before = meters.get("groupevent.admission").timer().count();
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        registrationService.join(event.getId(), "user-a");   // duplicate is still an admission call
        assertEquals(before + 2, meters.get("groupevent.admission").timer().count());
        assertTrue(meters.get("groupevent.admission").timer().totalTime(java.util.concurrent.TimeUnit.NANOSECONDS) > 0);
    }

    @Test
    void prometheusScrapeExportsTheLabMetricNamesWithBuckets() throws Exception {
        GroupEvent event = newEvent();
        registrationService.join(event.getId(), "user-a");
        consumer.pollOnce();
        streamMetrics.refreshNow();

        String body = mockMvc.perform(get("/actuator/prometheus")).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();

        if (System.getProperty("perflab.scrape.out") != null) {
            java.nio.file.Files.writeString(java.nio.file.Path.of(System.getProperty("perflab.scrape.out")), body);
        }
        for (String expected : new String[] {
                "groupevent_stream_length ", "groupevent_stream_lag ", "groupevent_stream_dlq_length ",
                "groupevent_stream_pending ", "groupevent_fulfillment_reclaimed_total ",
                "groupevent_admission_seconds_bucket{", "groupevent_admission_seconds_count{",
                "groupevent_registration_latency_seconds_bucket{",
                "groupevent_admission_total{"}) {
            assertTrue(body.contains(expected), "missing in scrape: " + expected);
        }
        assertTrue(!body.contains("groupevent_perf_fault"), "fault gauge must not exist when the lab is disabled");
    }
}
