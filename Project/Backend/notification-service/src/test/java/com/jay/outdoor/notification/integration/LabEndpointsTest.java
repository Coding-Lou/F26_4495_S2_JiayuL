package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.support.Eventually;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The key-protected lab endpoints, the actuator surface and the closed security perimeter, with a live broker. */
class LabEndpointsTest extends AbstractKafkaTest {

    private static final String BASE = "/internal/perf-lab/events";
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired MockMvc mvc;

    private MockHttpServletRequestBuilder withKey(MockHttpServletRequestBuilder builder) {
        return builder.header("X-Perf-Lab-Key", "test-lab-key");
    }

    private JsonNode body(MvcResult result) throws Exception {
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    @Test
    void everyLabEndpointRefusesARequestWithoutTheKeyOrWithAWrongKey() throws Exception {
        for (MockHttpServletRequestBuilder request : new MockHttpServletRequestBuilder[]{
                get(BASE + "/state"), post(BASE + "/pause"), post(BASE + "/resume"),
                post(BASE + "/publish?count=1"), post(BASE + "/reset"), post(BASE + "/publish-poison"),
                post(BASE + "/replay?partition=0&offset=0"),
                get(BASE + "/participation?groupEventId=" + UUID.randomUUID()),
                post(BASE + "/faults").contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"NONE\"}"),
                post(BASE + "/strategy").contentType(MediaType.APPLICATION_JSON).content("{\"strategy\":\"UNSAFE_NO_INBOX\"}"),
        }) {
            mvc.perform(request).andExpect(status().isForbidden());
        }
        mvc.perform(get(BASE + "/state").header("X-Perf-Lab-Key", "wrong")).andExpect(status().isForbidden());
        assertThat(strategy.current().name()).isEqualTo("INBOX");
        assertThat(faults.mode().name()).isEqualTo("NONE");
    }

    @Test
    void stateReportsIndependentCountersAndTheListener() throws Exception {
        JsonNode state = body(mvc.perform(withKey(get(BASE + "/state"))).andExpect(status().isOk()).andReturn());
        assertThat(state.path("tables").has("inboxRows")).isTrue();
        assertThat(state.path("tables").has("projectionRows")).isTrue();
        assertThat(state.path("tables").has("notificationIntents")).isTrue();
        assertThat(state.path("tables").has("unsafeLabIntents")).isTrue();
        assertThat(state.path("listener").path("state").asString()).isEqualTo("RUNNING");
        assertThat(state.path("strategy").asString()).isEqualTo("INBOX");
        for (String counter : new String[]{"processed", "duplicate", "failed", "dlt", "invalid"}) {
            assertThat(state.path("counters").has(counter)).as(counter).isTrue();
        }
    }

    @Test
    void publishDrivesTheConsumerAndTheCountersAgree() throws Exception {
        mvc.perform(withKey(post(BASE + "/reset"))).andExpect(status().isOk());
        double duplicatesBefore = meters.counter("otc.consumer.events", "outcome", "duplicate").count();
        JsonNode published = body(mvc.perform(withKey(post(BASE + "/publish?count=5&duplicates=7")))
                .andExpect(status().isOk()).andReturn());
        assertThat(published.path("uniqueEvents").asInt()).isEqualTo(5);
        assertThat(published.path("physicalRecords").asInt()).isEqualTo(12);
        assertThat(published.path("eventIds")).hasSize(5);

        Eventually.await("five effects", () -> count("notification_intents") == 5);
        Eventually.await("all twelve records inspected", () -> count("inbox_events") == 5);
        // Drain completely: the 7 duplicates must be consumed (and counted) before this test ends, otherwise
        // they can still be in flight when the next test resets the tables and would land in ITS inbox.
        Eventually.await("all seven duplicates consumed",
                () -> meters.counter("otc.consumer.events", "outcome", "duplicate").count() >= duplicatesBefore + 7);
        JsonNode state = body(mvc.perform(withKey(get(BASE + "/state"))).andReturn());
        assertThat(state.path("tables").path("inboxRows").asLong()).isEqualTo(5);
        assertThat(state.path("tables").path("projectionRows").asLong()).isEqualTo(5);
        assertThat(state.path("tables").path("notificationIntents").asLong()).isEqualTo(5);
        assertThat(state.path("tables").path("confirmedProjectionRows").asLong()).isEqualTo(5);
        mvc.perform(withKey(post(BASE + "/publish?count=0"))).andExpect(status().isBadRequest());
        mvc.perform(withKey(post(BASE + "/publish?count=100000"))).andExpect(status().isBadRequest());
    }

    @Test
    void theUnsafeStrategyVisiblyDuplicatesEffectsWhileTheInboxStrategyDoesNot() throws Exception {
        mvc.perform(withKey(post(BASE + "/reset"))).andExpect(status().isOk());
        mvc.perform(withKey(post(BASE + "/strategy")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"strategy\":\"UNSAFE_NO_INBOX\"}")).andExpect(status().isOk());

        mvc.perform(withKey(post(BASE + "/publish?count=1&duplicates=4"))).andExpect(status().isOk());
        Eventually.await("five unsafe effects for one logical event", () -> queries.counts().get("unsafeLabIntents") == 5);
        assertThat(queries.counts()).containsEntry("inboxRows", 0L).containsEntry("notificationIntents", 0L);

        mvc.perform(withKey(post(BASE + "/strategy")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"strategy\":\"INBOX\"}")).andExpect(status().isOk());
        mvc.perform(withKey(post(BASE + "/publish?count=1&duplicates=4"))).andExpect(status().isOk());
        Eventually.await("one safe effect", () -> queries.counts().get("notificationIntents") == 1);
        Eventually.await("all five records inspected", () -> meters.counter("otc.consumer.events", "outcome", "duplicate")
                .count() >= 4);
        assertThat(queries.counts()).containsEntry("notificationIntents", 1L).containsEntry("unsafeLabIntents", 5L);

        mvc.perform(withKey(post(BASE + "/strategy")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"strategy\":\"BOGUS\"}")).andExpect(status().isBadRequest());
    }

    @Test
    void faultsCanBeArmedThroughTheEndpointAndAreBounded() throws Exception {
        mvc.perform(withKey(post(BASE + "/faults")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"TRANSIENT_ERROR\",\"count\":2}")).andExpect(status().isOk());
        assertThat(faults.mode().name()).isEqualTo("TRANSIENT_ERROR");
        assertThat(faults.remaining()).isEqualTo(2);
        mvc.perform(withKey(post(BASE + "/faults")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"TRANSIENT_ERROR\",\"count\":1001}")).andExpect(status().isBadRequest());
        mvc.perform(withKey(post(BASE + "/faults")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"EXPLODE\",\"count\":1}")).andExpect(status().isBadRequest());
        mvc.perform(withKey(post(BASE + "/faults")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"mode\":\"NONE\"}")).andExpect(status().isOk());
        assertThat(faults.mode().name()).isEqualTo("NONE");
    }

    @Test
    void pauseStopsProcessingAndResumeCatchesUp() throws Exception {
        mvc.perform(withKey(post(BASE + "/pause"))).andExpect(status().isOk());
        Eventually.await("paused", () -> {
            try {
                return body(mvc.perform(withKey(get(BASE + "/state"))).andReturn())
                        .path("listener").path("state").asString().equals("PAUSED");
            } catch (Exception e) {
                return false;
            }
        });
        JsonNode published = body(mvc.perform(withKey(post(BASE + "/publish?count=1"))).andReturn());
        UUID eventId = UUID.fromString(published.path("eventIds").get(0).asString());
        Thread.sleep(1500);
        assertThat(inboxRowsFor(eventId)).as("nothing is processed while paused").isZero();

        mvc.perform(withKey(post(BASE + "/resume"))).andExpect(status().isOk());
        Eventually.await("processed after resume", () -> inboxRowsFor(eventId) == 1);
    }

    @Test
    void participationStatisticsComeFromTheProjection() throws Exception {
        mvc.perform(withKey(post(BASE + "/reset"))).andExpect(status().isOk());
        UUID groupEvent = UUID.randomUUID();
        jdbc.update("INSERT INTO registration_projection (registration_id, group_event_id, participant_ref, status, "
                + "aggregate_version) VALUES (?, ?, 'a', 'CONFIRMED', 1), (?, ?, 'b', 'CONFIRMED', 1), (?, ?, 'c', 'CANCELLED', 2)",
                UUID.randomUUID(), groupEvent, UUID.randomUUID(), groupEvent, UUID.randomUUID(), groupEvent);
        JsonNode stats = body(mvc.perform(withKey(get(BASE + "/participation?groupEventId=" + groupEvent)))
                .andExpect(status().isOk()).andReturn());
        assertThat(stats.path("confirmed").asLong()).isEqualTo(2);
        assertThat(stats.path("cancelled").asLong()).isEqualTo(1);
        mvc.perform(withKey(post(BASE + "/reset"))).andExpect(status().isOk());
    }

    @Test
    void onlyHealthAndPrometheusAreOpenAndEverythingElseIsDenied() throws Exception {
        mvc.perform(get("/actuator/health")).andExpect(status().isOk());
        mvc.perform(get("/actuator/health/readiness")).andExpect(status().isOk()).andExpect(content().string(
                org.hamcrest.Matchers.containsString("UP")));
        mvc.perform(get("/actuator/health/liveness")).andExpect(status().isOk());
        MvcResult prometheus = mvc.perform(get("/actuator/prometheus")).andExpect(status().isOk()).andReturn();
        String text = prometheus.getResponse().getContentAsString();
        assertThat(text).contains("otc_consumer_events_total{application=\"notification-service\",outcome=\"processed\"")
                .contains("otc_consumer_processing_duration_seconds_bucket")
                .contains("otc_consumer_lag_commit_to_effect_seconds_bucket")
                .contains("otc_consumer_effects_committed_total")
                .contains("otc_consumer_inbox_rows")
                .contains("otc_consumer_retries_total")
                .contains("otc_consumer_rebalances_total")
                .contains("kafka_consumer");
        mvc.perform(get("/actuator/env")).andExpect(status().isForbidden());
        mvc.perform(get("/api/anything")).andExpect(status().isForbidden());
        mvc.perform(post("/api/anything")).andExpect(status().isForbidden());
    }
}
