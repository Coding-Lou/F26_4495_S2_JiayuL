package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The lab flag is on but no key is configured: the endpoints answer 404 whatever header is sent. */
@SpringBootTest(properties = {
        "notification.consumer.auto-startup=false",
        "notification.kafka.create-topics=false",
        "notification.perf-lab.enabled=true",
        "notification.perf-lab.key="
})
@AutoConfigureMockMvc
class LabWithoutKeyTest {

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", TestPostgres.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", TestPostgres.INSTANCE::getUsername);
        registry.add("spring.datasource.password", TestPostgres.INSTANCE::getPassword);
    }

    @Autowired MockMvc mvc;

    @Test
    void withoutAConfiguredKeyTheLabEndpointsDoNotExistForTheCaller() throws Exception {
        mvc.perform(get("/internal/perf-lab/events/state")).andExpect(status().isNotFound());
        mvc.perform(get("/internal/perf-lab/events/state").header("X-Perf-Lab-Key", "anything"))
                .andExpect(status().isNotFound());
    }
}
