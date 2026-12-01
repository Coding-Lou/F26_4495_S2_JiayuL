package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.entity.GroupEvent;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import static org.hamcrest.Matchers.is;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** A full origin bulkhead answers 503 with Retry-After instead of queueing on the database. */
@TestPropertySource(properties = {
        "activity.read-cache.origin.max-concurrent=1",
        "activity.read-cache.origin.acquire-timeout=100ms"
})
class ReadCacheSaturationApiTests extends AbstractReadCacheTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    EventOriginLoader origin;

    @Test
    void aSaturatedOriginIsAnExplicit503AndRecoversWhenThePermitIsFree() throws Exception {
        GroupEvent event = newEvent("saturated");
        CountDownLatch holding = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        async(() -> origin.withPermit(() -> {
            holding.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return null;
        }));
        assertTrue(holding.await(5, TimeUnit.SECONDS));

        mockMvc.perform(get("/api/group-events/{id}", event.getId()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(header().string("Retry-After", is("2")))
                .andExpect(jsonPath("$.code").value("EVENT_READ_UNAVAILABLE"));

        release.countDown();
        await("the permit is free", () -> origin.activeLoads() == 0);
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(status().isOk());
    }
}
