package com.jay.outdoor.activity.perflab;

import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import com.jay.outdoor.activity.support.KafkaTestClient;
import com.jay.outdoor.activity.support.TestKafka;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The lab-only event endpoints: key protected, synthetic rows only, the unsafe baseline and the outbox variant. */
@TestPropertySource(properties = {
        "activity.perf-lab.enabled=true",
        "activity.perf-lab.key=lab-secret-key"
})
class EventsLabControllerTests extends AbstractReadCacheTest {

    private static final String BASE = "/internal/perf-lab/events";
    private static final String HEADER = "X-Perf-Lab-Key";
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @DynamicPropertySource
    static void kafkaProperties(DynamicPropertyRegistry registry) {
        registry.add("spring.kafka.bootstrap-servers", TestKafka::bootstrapServers);
    }

    @Autowired
    MockMvc mockMvc;

    @Test
    void everyEndpointRefusesAMissingOrWrongKey() throws Exception {
        long before = jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class);
        mockMvc.perform(get(BASE + "/cdc/state")).andExpect(status().isForbidden());
        mockMvc.perform(get(BASE + "/cdc/state").header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/dual-write?count=1")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/outbox-variant?count=1").header(HEADER, "nope")).andExpect(status().isForbidden());
        assertEquals(before, jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class));
    }

    @Test
    void theCdcStateReportsTheModeAndThatNoConsumerRunsByDefault() throws Exception {
        mockMvc.perform(get(BASE + "/cdc/state").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.invalidationMode").value("OUTBOX_RELAY"))
                .andExpect(jsonPath("$.consumerPresent").value(false));
    }

    @Test
    void parametersAreValidated() throws Exception {
        mockMvc.perform(post(BASE + "/dual-write?count=0").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/dual-write?count=5&failEveryNth=-1").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/outbox-variant?count=1000000").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
    }

    @Test
    void theDualWriteBaselineCommitsRowsThatAreNeverPublishedWhenTheCrashHitsBetweenCommitAndSend() throws Exception {
        long registrationsBefore = jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class);
        long eventsBefore = jdbc.queryForObject("SELECT count(*) FROM group_events", Long.class);

        String body = mockMvc.perform(post(BASE + "/dual-write?count=10&failEveryNth=5").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.variant").value("DUAL_WRITE"))
                .andExpect(jsonPath("$.committed").value(10))
                .andExpect(jsonPath("$.sent").value(8))
                .andExpect(jsonPath("$.committedButNeverSent").value(2))
                .andReturn().getResponse().getContentAsString();
        JsonNode result = JSON.readTree(body);
        Set<String> lost = new HashSet<>();
        result.get("committedButNeverSentIds").forEach(n -> lost.add(n.stringValue()));
        assertEquals(2, lost.size());

        // The business table holds all ten rows...
        assertEquals(10, jdbc.queryForObject(
                "SELECT count(*) FROM perflab_e14_business WHERE variant = 'DUAL_WRITE' AND id IN (SELECT id FROM perflab_e14_business) "
                        + "AND created_at > now() - interval '1 minute'", Long.class).intValue());
        // ...the broker received only eight, and none of the lost ones.
        Set<String> published = new HashSet<>();
        for (ConsumerRecord<byte[], byte[]> r : KafkaTestClient.readAll(EventsLabController.DIRECT_TOPIC, Duration.ofSeconds(2))) {
            published.add(new String(r.key(), StandardCharsets.UTF_8));
        }
        assertTrue(published.size() >= 8);
        lost.forEach(id -> assertFalse(published.contains(id), "a lost row must not be on the topic: " + id));
        assertEquals(registrationsBefore, jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class));
        assertEquals(eventsBefore, jdbc.queryForObject("SELECT count(*) FROM group_events", Long.class));
    }

    @Test
    void theOutboxVariantCommitsEveryRowTogetherWithItsOutboxRowEvenWhenTheSimulatedFailureHits() throws Exception {
        long registrationsBefore = jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class);
        long outboxBefore = jdbc.queryForObject(
                "SELECT count(*) FROM registration_domain_outbox WHERE aggregatetype = 'LabOutbox'", Long.class);

        String body = mockMvc.perform(post(BASE + "/outbox-variant?count=10&failEveryNth=5").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.variant").value("OUTBOX"))
                .andExpect(jsonPath("$.committed").value(10))
                .andExpect(jsonPath("$.outboxRows").value(10))
                .andExpect(jsonPath("$.failureInjectedAfterCommit").value(2))
                .andReturn().getResponse().getContentAsString();
        JsonNode result = JSON.readTree(body);

        assertEquals(outboxBefore + 10, jdbc.queryForObject(
                "SELECT count(*) FROM registration_domain_outbox WHERE aggregatetype = 'LabOutbox'", Long.class));
        for (JsonNode id : result.get("failureInjectedIds")) {
            assertEquals(1, jdbc.queryForObject(
                    "SELECT count(*) FROM registration_domain_outbox WHERE aggregatetype = 'LabOutbox' AND aggregateid = ?",
                    Long.class, id.stringValue()), "the failure injected after commit loses nothing");
            assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM perflab_e14_business WHERE id = ?::uuid",
                    Long.class, id.stringValue()));
        }
        assertEquals(registrationsBefore, jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class));
        jdbc.update("DELETE FROM registration_domain_outbox WHERE aggregatetype = 'LabOutbox'");
    }

    @Test
    void touchAndRollbackRefuseAMissingOrWrongKey() throws Exception {
        UUID id = UUID.randomUUID();
        insertEvent(id, "ED-key-check");
        mockMvc.perform(post(BASE + "/touch/" + id)).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/touch/" + id).header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/rollback-tx?id=" + id)).andExpect(status().isForbidden());
        mockMvc.perform(get(BASE + "/clock")).andExpect(status().isForbidden());
        assertEquals(1L, revisionOf(id));
    }

    @Test
    void touchChangesOnlySyntheticEventsAndReturnsTheNewRevisionAndCommitBounds() throws Exception {
        UUID synthetic = UUID.randomUUID();
        UUID perfLab = UUID.randomUUID();
        UUID real = UUID.randomUUID();
        insertEvent(synthetic, "ED-run: touch me");
        insertEvent(perfLab, "Perf-Lab run: touch me");
        insertEvent(real, "Stawamus Chief Summit");

        mockMvc.perform(post(BASE + "/touch/" + synthetic).header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.revision").value(2))
                .andExpect(jsonPath("$.statementClockMs").isNumber())
                .andExpect(jsonPath("$.afterCommitMs").isNumber())
                .andExpect(jsonPath("$.serverNowMs").isNumber());
        mockMvc.perform(post(BASE + "/touch/" + synthetic).header(HEADER, "lab-secret-key"))
                .andExpect(jsonPath("$.revision").value(3));
        mockMvc.perform(post(BASE + "/touch/" + perfLab).header(HEADER, "lab-secret-key")).andExpect(status().isOk());
        assertTrue(jdbc.queryForObject("SELECT title FROM group_events WHERE id = ?", String.class, synthetic).startsWith("ED-run: touch me [touch "));

        mockMvc.perform(post(BASE + "/touch/" + real).header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/touch/" + UUID.randomUUID()).header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        assertEquals(1L, revisionOf(real), "a real event is never touched");
        assertEquals("Stawamus Chief Summit", jdbc.queryForObject("SELECT title FROM group_events WHERE id = ?", String.class, real));
    }

    @Test
    void rollbackTxChangesAndInsertsInsideTheTransactionButCommitsNothing() throws Exception {
        UUID id = UUID.randomUUID();
        insertEvent(id, "ED-run: rollback me");
        long outboxBefore = jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class);
        long cacheOutboxBefore = jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ?", Long.class, id);

        String body = mockMvc.perform(post(BASE + "/rollback-tx?id=" + id + "&holdMs=200").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.rolledBack").value(true))
                .andExpect(jsonPath("$.updatedRows").value(1))
                .andExpect(jsonPath("$.revisionInsideTransaction").value(2))
                .andExpect(jsonPath("$.outboxRowsInsideTransaction").value(1))
                .andExpect(jsonPath("$.outboxRowsAfterRollback").value(0))
                .andExpect(jsonPath("$.revisionAfterRollback").value(1))
                .andReturn().getResponse().getContentAsString();
        JsonNode result = JSON.readTree(body);

        assertEquals(1L, revisionOf(id));
        assertEquals("ED-run: rollback me", jdbc.queryForObject("SELECT title FROM group_events WHERE id = ?", String.class, id));
        assertEquals(outboxBefore, jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class));
        assertEquals(0L, jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox WHERE aggregateid = ?",
                Long.class, result.get("aggregateId").stringValue()));
        assertEquals(cacheOutboxBefore, jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ?", Long.class, id));
        assertTrue(result.get("heldMs").intValue() == 200);
    }

    @Test
    void rollbackTxValidatesTheHoldAndRefusesRealEvents() throws Exception {
        UUID real = UUID.randomUUID();
        insertEvent(real, "Lynn Canyon Loop");
        UUID synthetic = UUID.randomUUID();
        insertEvent(synthetic, "ED-run: hold");
        mockMvc.perform(post(BASE + "/rollback-tx?id=" + real).header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/rollback-tx?id=" + synthetic + "&holdMs=5001").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/rollback-tx?id=" + synthetic + "&holdMs=-1").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        assertEquals(1L, revisionOf(real));
        assertEquals(1L, revisionOf(synthetic));
    }

    @Test
    void theClockEndpointReturnsTheWallClock() throws Exception {
        long before = System.currentTimeMillis();
        String body = mockMvc.perform(get(BASE + "/clock").header(HEADER, "lab-secret-key")).andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        long now = JSON.readTree(body).get("nowMs").longValue();
        assertTrue(now >= before && now <= System.currentTimeMillis());
    }
}
