package com.jay.outdoor.activity.perflab;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import io.micrometer.core.instrument.MeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** Default configuration (lab disabled): no bean, no endpoint, no gauge. */
class PerfLabFaultSwitchDisabledTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    ApplicationContext context;
    @Autowired
    MeterRegistry meters;

    @Test
    void noFaultBeansExistByDefault() {
        assertEquals(0, context.getBeansOfType(PerfLabFaultSwitch.class).size());
        assertEquals(0, context.getBeansOfType(PerfLabFaultController.class).size());
        assertEquals(0, context.getBeansOfType(ConsumerFaultGate.class).size());
        assertEquals(0, meters.find("groupevent.perf.fault").gauges().size());
    }

    @Test
    void theEndpointIsAbsentAndStillProtected() throws Exception {
        mockMvc.perform(get("/internal/perf-lab/consumer").header("X-Perf-Lab-Key", "x"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/internal/perf-lab/consumer").header("X-Perf-Lab-Key", "x")
                .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"PAUSED_BEFORE_READ\"}")
                .with(jwt()))
                .andExpect(status().isNotFound());
    }
}
