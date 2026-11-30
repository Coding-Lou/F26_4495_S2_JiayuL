package com.jay.outdoor.activity.perflab;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationConsumerProperties;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.http.MediaType;

/** The test-only fault switch with the lab enabled and a key configured. */
@TestPropertySource(properties = {
        "activity.perf-lab.enabled=true",
        "activity.perf-lab.key=lab-secret-key"
})
class PerfLabFaultSwitchTests extends AbstractIntegrationTest {

    private static final String URL = "/internal/perf-lab/consumer";
    private static final String HEADER = "X-Perf-Lab-Key";

    @Autowired
    MockMvc mockMvc;
    @Autowired
    PerfLabFaultSwitch faults;
    @Autowired
    MeterRegistry meters;

    @BeforeEach
    void clean() {
        faults.set(ConsumerFaultMode.NONE);
    }

    @AfterEach
    void restore() {
        faults.set(ConsumerFaultMode.NONE);
    }

    @Test
    void missingOrWrongKeyIsForbiddenAndChangesNothing() throws Exception {
        mockMvc.perform(get(URL)).andExpect(status().isForbidden());
        mockMvc.perform(get(URL).header(HEADER, "wrong")).andExpect(status().isForbidden());
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key-x").contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"PAUSED_BEFORE_READ\"}")).andExpect(status().isForbidden());
        mockMvc.perform(post(URL).contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"PAUSED_BEFORE_READ\"}")).andExpect(status().isForbidden());
        assertEquals(ConsumerFaultMode.NONE, faults.mode());
    }

    @Test
    void rightKeyReadsAndSwitchesModes() throws Exception {
        mockMvc.perform(get(URL).header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("NONE"));
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key").contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"PAUSED_BEFORE_READ\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("PAUSED_BEFORE_READ"))
                .andExpect(jsonPath("$.autoResetAt").isNotEmpty());
        assertEquals(1d, meters.get("groupevent.perf.fault").tag("mode", "PAUSED_BEFORE_READ").gauge().value());
        assertEquals(0d, meters.get("groupevent.perf.fault").tag("mode", "STOP_AFTER_READ").gauge().value());
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key").contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"STOP_AFTER_READ\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("STOP_AFTER_READ"));
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key").contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"NONE\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.mode").value("NONE"))
                .andExpect(jsonPath("$.autoResetAt").doesNotExist());
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key").contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"EXPLODE\"}")).andExpect(status().isBadRequest());
        mockMvc.perform(post(URL).header(HEADER, "lab-secret-key").contentType(MediaType.APPLICATION_JSON)
                .content("{}")).andExpect(status().isBadRequest());
    }

    @Test
    void applicationEndpointsStillRequireAuthenticationWhenTheLabIsEnabled() throws Exception {
        // Personal endpoints stay protected (the event list itself is public for homepage discovery).
        mockMvc.perform(get("/api/group-events/registrations/me")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/internal/other")).andExpect(status().isUnauthorized());
    }

    @Test
    void faultAutoResetsAfterTheBoundedTime() {
        MutableClock clock = new MutableClock(Instant.parse("2026-01-01T00:00:00Z"));
        PerfLabFaultSwitch local = new PerfLabFaultSwitch(clock, new io.micrometer.core.instrument.simple.SimpleMeterRegistry(),
                Duration.ofSeconds(60));

        assertEquals(ConsumerFaultMode.NONE, local.mode());
        assertNull(local.autoResetAt());
        local.set(ConsumerFaultMode.PAUSED_BEFORE_READ);
        assertNotNull(local.autoResetAt());
        clock.advance(Duration.ofSeconds(59));
        assertEquals(ConsumerFaultMode.PAUSED_BEFORE_READ, local.mode());
        clock.advance(Duration.ofSeconds(1));
        assertEquals(ConsumerFaultMode.NONE, local.mode());
        assertNull(local.autoResetAt());

        local.set(ConsumerFaultMode.STOP_AFTER_READ);
        clock.advance(Duration.ofSeconds(61));
        assertEquals(ConsumerFaultMode.NONE, local.mode());
    }

    @Test
    void defaultAutoResetIsFiveMinutes() {
        assertEquals(Duration.ofSeconds(300), faults.autoReset());
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public java.time.ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
