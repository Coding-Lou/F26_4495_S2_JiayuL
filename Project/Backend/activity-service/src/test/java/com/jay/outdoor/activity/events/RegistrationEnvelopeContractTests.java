package com.jay.outdoor.activity.events;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Instant;
import java.util.UUID;
import java.util.function.BiConsumer;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

/**
 * The envelope written by the recorder satisfies exactly what the downstream parser enforces:
 * payload.status matches the event type, aggregateId equals payload.registrationId (string form),
 * aggregateType is "Registration", aggregateVersion is CONFIRMED 1 / CANCELLED 2 (so at least 1),
 * schemaVersion is 1, eventId is a UUID and occurredAt is an ISO-8601 instant.
 */
class RegistrationEnvelopeContractTests {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private JsonNode written(BiConsumer<DomainOutboxRecorder, UUID[]> action) throws Exception {
        DomainOutboxWriter writer = mock(DomainOutboxWriter.class);
        DomainOutboxProperties properties = DomainOutboxProperties.enabledWith(java.time.Duration.ofHours(24), 10);
        DomainOutboxRecorder recorder = new DomainOutboxRecorder(properties, writer,
                new DomainOutboxMetrics(new SimpleMeterRegistry(), properties, Clock.systemUTC()), Clock.systemUTC());
        UUID[] ids = {UUID.randomUUID(), UUID.randomUUID()};
        action.accept(recorder, ids);
        ArgumentCaptor<String> json = ArgumentCaptor.forClass(String.class);
        verify(writer).insert(any(RegistrationEventEnvelope.class), json.capture());
        return JSON.readTree(json.getValue());
    }

    private void assertContract(JsonNode e, String type, String status, long version, UUID registrationId, UUID groupEventId) {
        assertEquals(type, e.get("eventType").stringValue());
        assertEquals(status, e.get("payload").get("status").stringValue());
        assertEquals("Registration", e.get("aggregateType").stringValue());
        assertEquals(registrationId.toString(), e.get("payload").get("registrationId").stringValue());
        assertEquals(e.get("payload").get("registrationId").stringValue(), e.get("aggregateId").stringValue());
        assertEquals(version, e.get("aggregateVersion").longValue());
        assertTrue(e.get("aggregateVersion").longValue() >= 1);
        assertEquals(1, e.get("schemaVersion").intValue());
        assertDoesNotThrow(() -> UUID.fromString(e.get("eventId").stringValue()));
        assertDoesNotThrow(() -> Instant.parse(e.get("occurredAt").stringValue()));
        assertEquals(groupEventId.toString(), e.get("payload").get("groupEventId").stringValue());
        assertEquals("user-sub", e.get("payload").get("participantRef").stringValue());
        assertTrue(e.has("causationId") && e.get("causationId").isNull());
        assertTrue(e.get("eventId").isString() && e.get("occurredAt").isString() && e.get("aggregateId").isString());
    }

    @Test
    void registrationConfirmedSatisfiesTheDownstreamRules() throws Exception {
        UUID[] captured = new UUID[2];
        JsonNode e = written((recorder, ids) -> {
            captured[0] = ids[0];
            captured[1] = ids[1];
            recorder.recordConfirmed(ids[0], ids[1], "user-sub");
        });
        assertContract(e, "RegistrationConfirmed", "CONFIRMED", 1, captured[0], captured[1]);
    }

    @Test
    void registrationCancelledSatisfiesTheDownstreamRules() throws Exception {
        UUID[] captured = new UUID[2];
        JsonNode e = written((recorder, ids) -> {
            captured[0] = ids[0];
            captured[1] = ids[1];
            recorder.recordCancelled(ids[0], ids[1], "user-sub");
        });
        assertContract(e, "RegistrationCancelled", "CANCELLED", 2, captured[0], captured[1]);
    }
}
