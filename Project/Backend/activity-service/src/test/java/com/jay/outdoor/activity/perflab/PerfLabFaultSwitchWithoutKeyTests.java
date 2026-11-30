package com.jay.outdoor.activity.perflab;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

/** Enabled but without a configured key: the endpoint refuses everything, even a header. */
@TestPropertySource(properties = {"activity.perf-lab.enabled=true", "activity.perf-lab.key="})
class PerfLabFaultSwitchWithoutKeyTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    PerfLabFaultSwitch faults;

    @Test
    void anEmptyConfiguredKeyRefusesEveryRequest() throws Exception {
        mockMvc.perform(get("/internal/perf-lab/consumer")).andExpect(status().isNotFound());
        mockMvc.perform(get("/internal/perf-lab/consumer").header("X-Perf-Lab-Key", "")).andExpect(status().isNotFound());
        mockMvc.perform(post("/internal/perf-lab/consumer").header("X-Perf-Lab-Key", "anything")
                .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"PAUSED_BEFORE_READ\"}"))
                .andExpect(status().isNotFound());
        org.junit.jupiter.api.Assertions.assertEquals(ConsumerFaultMode.NONE, faults.mode());
    }
}
