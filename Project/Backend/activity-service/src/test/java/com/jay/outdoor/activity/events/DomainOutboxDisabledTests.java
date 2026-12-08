package com.jay.outdoor.activity.events;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The default (flag off): the registration paths behave as before and nothing of the domain outbox is visible. */
class DomainOutboxDisabledTests extends AbstractIntegrationTest {

    @Autowired GroupEventService eventService;
    @Autowired EventRegistrationService registrationService;
    @Autowired GroupEventRegistrationConsumer consumer;
    @Autowired GroupEventSeatStore seatStore;
    @Autowired StringRedisTemplate redis;
    @Autowired JdbcTemplate jdbc;
    @Autowired EventRegistrationRepository registrations;
    @Autowired GroupEventRepository events;
    @Autowired DomainOutboxRecorder recorder;
    @Autowired MeterRegistry meters;
    @Autowired ApplicationContext context;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM registration_domain_outbox");
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    @Test
    void confirmationAndCancellationWriteNoRowsAndRegisterNoMeters() {
        GroupEvent event = eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));
        registrationService.join(event.getId(), "user-a");
        RegistrationStreamTestSupport.pollOnce(consumer);
        assertEquals("CONFIRMED", jdbc.queryForObject("SELECT status FROM event_registrations", String.class));
        assertTrue(registrationService.cancel(event.getId(), "user-a"));

        assertEquals(0, jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class));
        assertFalse(recorder.isEnabled());
        assertTrue(meters.getMeters().stream().noneMatch(m -> m.getId().getName().startsWith("otc.events.outbox")));
        assertFalse(context.containsBean("domainOutboxMaintenance"), "no cleanup or gauges while the feature is off");
    }
}
