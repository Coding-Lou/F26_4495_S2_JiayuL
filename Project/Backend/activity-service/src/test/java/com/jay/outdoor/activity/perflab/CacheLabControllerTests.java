package com.jay.outdoor.activity.perflab;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import com.jay.outdoor.activity.readcache.CacheLabControls;
import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The cache experiment controls: key protected, an allow-list, and always reversible. */
@TestPropertySource(properties = {
        "activity.perf-lab.enabled=true",
        "activity.perf-lab.key=lab-secret-key"
})
class CacheLabControllerTests extends AbstractReadCacheTest {

    private static final String BASE = "/internal/perf-lab/cache";
    private static final String HEADER = "X-Perf-Lab-Key";

    @Autowired
    MockMvc mockMvc;
    @Autowired
    CacheLabControls controls;
    @Autowired
    CaffeineEventCache l1;

    @AfterEach
    void restore() {
        controls.strategy(CacheLabControls.Strategy.FULL);
        controls.clearRedisFault();
        controls.stopDroppingInvalidations();
        controls.reconcileEnabled(true);
    }

    @Test
    void everyEndpointRefusesAMissingOrWrongKey() throws Exception {
        mockMvc.perform(get(BASE + "/strategy")).andExpect(status().isForbidden());
        mockMvc.perform(get(BASE + "/strategy").header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/redis-fault").header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/evict/" + java.util.UUID.randomUUID())).andExpect(status().isForbidden());
        mockMvc.perform(get(BASE + "/counters")).andExpect(status().isForbidden());
        assertEquals(CacheLabControls.Strategy.FULL, controls.strategy());
        assertFalse(controls.redisFaultActive());
    }

    @Test
    void theStrategyCanBeChangedFromAnAllowListAndRestored() throws Exception {
        mockMvc.perform(post(BASE + "/strategy").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"strategy\":\"UNCACHED\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.strategy").value("UNCACHED"));
        assertEquals(CacheLabControls.Strategy.UNCACHED, controls.strategy());
        mockMvc.perform(post(BASE + "/strategy").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"strategy\":\"DROP TABLE\"}"))
                .andExpect(status().isBadRequest());
        assertEquals(CacheLabControls.Strategy.UNCACHED, controls.strategy(), "an unknown value changes nothing");
        mockMvc.perform(post(BASE + "/strategy").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"strategy\":\"full\"}"))
                .andExpect(status().isOk());
        assertEquals(CacheLabControls.Strategy.FULL, controls.strategy());
    }

    @Test
    void theSimulatedFaultsAreBoundedAndReversible() throws Exception {
        mockMvc.perform(post(BASE + "/redis-fault").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"seconds\":100000}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.seconds").value(120));
        assertTrue(controls.redisFaultActive());
        mockMvc.perform(delete(BASE + "/redis-fault").header(HEADER, "lab-secret-key")).andExpect(status().isOk());
        assertFalse(controls.redisFaultActive());

        mockMvc.perform(post(BASE + "/invalidation-drop").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"seconds\":5}")).andExpect(status().isOk());
        assertTrue(controls.droppingInvalidations());
        mockMvc.perform(delete(BASE + "/invalidation-drop").header(HEADER, "lab-secret-key")).andExpect(status().isOk());
        assertFalse(controls.droppingInvalidations());

        mockMvc.perform(post(BASE + "/reconcile").header(HEADER, "lab-secret-key")
                        .contentType(MediaType.APPLICATION_JSON).content("{\"enabled\":false}"))
                .andExpect(jsonPath("$.reconcileEnabled").value(false));
        assertFalse(controls.reconcileEnabled());
    }

    @Test
    void stateEvictAndCountersDescribeOnlyTheReadCache() throws Exception {
        GroupEvent event = newEvent("lab-state");
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(status().isOk());
        mockMvc.perform(get(BASE + "/state/{id}", event.getId()).header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.l1.present").value(true))
                .andExpect(jsonPath("$.l1.revision").value(1))
                .andExpect(jsonPath("$.l2.dataRevision").value(1))
                .andExpect(jsonPath("$.l2.fence").value(1));
        mockMvc.perform(post(BASE + "/evict/{id}", event.getId()).header(HEADER, "lab-secret-key")).andExpect(status().isOk());
        assertTrue(l1.get(event.getId()).isEmpty(), "evict removed the L1 entry of that event only");
        mockMvc.perform(get(BASE + "/state/{id}", event.getId()).header(HEADER, "lab-secret-key"))
                .andExpect(jsonPath("$.l1.present").value(false))
                .andExpect(jsonPath("$.l2.dataRevision").doesNotExist());
        mockMvc.perform(get(BASE + "/counters").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.meters").exists());
    }
}
