package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import com.jay.outdoor.notification.consumer.ConsumerStrategy;
import com.jay.outdoor.notification.lab.DltReplayService;
import com.jay.outdoor.notification.lab.EventLabController;
import com.jay.outdoor.notification.lab.SyntheticEventPublisher;
import com.jay.outdoor.notification.support.TestPostgres;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.ApplicationContext;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** With the default configuration (lab flag off) nothing of the lab exists. */
@SpringBootTest(properties = {
        "notification.consumer.auto-startup=false",
        "notification.kafka.create-topics=false",
        "notification.perf-lab.key=a-key-that-must-not-matter"
})
@AutoConfigureMockMvc
class LabDisabledTest {

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", TestPostgres.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", TestPostgres.INSTANCE::getUsername);
        registry.add("spring.datasource.password", TestPostgres.INSTANCE::getPassword);
    }

    @Autowired ApplicationContext context;
    @Autowired MockMvc mvc;
    @Autowired ConsumerStrategy strategy;

    @Test
    void noLabBeanExistsAndNoLabRouteAnswers() throws Exception {
        assertThat(context.getBeanNamesForType(EventLabController.class)).isEmpty();
        assertThat(context.getBeanNamesForType(SyntheticEventPublisher.class)).isEmpty();
        assertThat(context.getBeanNamesForType(DltReplayService.class)).isEmpty();
        mvc.perform(get("/internal/perf-lab/events/state").header("X-Perf-Lab-Key", "a-key-that-must-not-matter"))
                .andExpect(status().isForbidden());
        mvc.perform(post("/internal/perf-lab/events/faults").header("X-Perf-Lab-Key", "a-key-that-must-not-matter"))
                .andExpect(status().isForbidden());
    }

    @Test
    void theUnsafeBaselineCannotBeEnabled() {
        assertThatThrownBy(() -> strategy.set(ConsumerMode.UNSAFE_NO_INBOX)).isInstanceOf(IllegalStateException.class);
        assertThat(strategy.current()).isEqualTo(ConsumerMode.INBOX);
    }

    @Test
    void readinessReflectsTheDatabaseOnly() throws Exception {
        // The Kafka broker configured here does not exist: the service is still ready (ADR-8).
        mvc.perform(get("/actuator/health/readiness")).andExpect(status().isOk());
    }
}
