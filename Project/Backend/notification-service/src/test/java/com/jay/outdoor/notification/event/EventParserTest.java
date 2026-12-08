package com.jay.outdoor.notification.event;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class EventParserTest {

    private final EventParser parser = new EventParser();

    private static final String REG = "11111111-1111-1111-1111-111111111111";
    private static final String GRP = "22222222-2222-2222-2222-222222222222";
    private static final String EVT = "33333333-3333-3333-3333-333333333333";

    private static String json(int schemaVersion, String type, String status, long version) {
        return """
                {"eventId":"%s","eventType":"%s","aggregateType":"Registration","aggregateId":"%s",
                 "aggregateVersion":%d,"occurredAt":"2026-11-30T12:00:00Z","schemaVersion":%d,
                 "correlationId":"c-1","causationId":null,
                 "payload":{"registrationId":"%s","groupEventId":"%s","participantRef":"sub-1","status":"%s"}}
                """.formatted(EVT, type, REG, version, schemaVersion, REG, GRP, status);
    }

    @Test
    void parsesAConfirmedEventOfSchemaVersion1() {
        EventEnvelope e = parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1));
        assertThat(e.eventId()).isEqualTo(UUID.fromString(EVT));
        assertThat(e.eventType()).isEqualTo(EventType.REGISTRATION_CONFIRMED);
        assertThat(e.aggregateVersion()).isEqualTo(1);
        assertThat(e.schemaVersion()).isEqualTo(1);
        assertThat(e.occurredAt()).hasToString("2026-11-30T12:00:00Z");
        assertThat(e.causationId()).isNull();
        assertThat(e.payload().status()).isEqualTo("CONFIRMED");
        assertThat(e.payload().participantRef()).isEqualTo("sub-1");
    }

    @Test
    void routesTheEventTypeToItsIntentType() {
        assertThat(parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1)).eventType().intentType())
                .isEqualTo("CONFIRMATION");
        assertThat(parser.parse(json(1, "RegistrationCancelled", "CANCELLED", 2)).eventType().intentType())
                .isEqualTo("CANCELLATION");
    }

    @Test
    void acceptsAdditiveSchemaVersion2AndIgnoresUnknownFields() {
        String v2 = json(2, "RegistrationConfirmed", "CONFIRMED", 1)
                .replace("\"causationId\":null,", "\"causationId\":null,\"newTopLevel\":{\"a\":1},")
                .replace("\"participantRef\":\"sub-1\"", "\"participantRef\":\"sub-1\",\"seatNumber\":7");
        EventEnvelope e = parser.parse(v2);
        assertThat(e.schemaVersion()).isEqualTo(2);
        assertThat(e.payload().participantRef()).isEqualTo("sub-1");
    }

    @Test
    void rejectsAnUnsupportedSchemaVersionWithoutRetryableSemantics() {
        assertThatThrownBy(() -> parser.parse(json(99, "RegistrationConfirmed", "CONFIRMED", 1)))
                .isInstanceOf(UnsupportedSchemaException.class)
                .extracting(e -> ((UnsupportedSchemaException) e).schemaVersion()).isEqualTo(99);
        assertThatThrownBy(() -> parser.parse(json(0, "RegistrationConfirmed", "CONFIRMED", 1)))
                .isInstanceOf(UnsupportedSchemaException.class);
    }

    @Test
    void unwrapsAJsonStringWrapper() {
        String inner = json(1, "RegistrationConfirmed", "CONFIRMED", 1);
        String wrapped = "\"" + inner.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\"";
        assertThat(parser.parse(wrapped.getBytes(StandardCharsets.UTF_8)).eventId()).isEqualTo(UUID.fromString(EVT));
    }

    @Test
    void rejectsMissingRequiredFields() {
        for (String field : new String[]{"eventId", "eventType", "aggregateType", "aggregateId", "aggregateVersion",
                "occurredAt", "schemaVersion", "payload"}) {
            String broken = json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                    .replace("\"" + field + "\"", "\"x" + field + "\"");
            assertThatThrownBy(() -> parser.parse(broken))
                    .as("missing " + field)
                    .isInstanceOfAny(InvalidEventException.class, UnsupportedSchemaException.class);
        }
        for (String field : new String[]{"registrationId", "groupEventId", "participantRef", "status"}) {
            String broken = json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                    .replace("\"" + field + "\":\"", "\"x" + field + "\":\"");
            assertThatThrownBy(() -> parser.parse(broken)).as("missing payload." + field)
                    .isInstanceOf(InvalidEventException.class);
        }
    }

    @Test
    void rejectsInvalidValues() {
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 0)))
                .isInstanceOf(InvalidEventException.class).hasMessageContaining("aggregateVersion");
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationExploded", "CONFIRMED", 1)))
                .isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CANCELLED", 1)))
                .isInstanceOf(InvalidEventException.class).hasMessageContaining("status");
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                .replace(EVT, "not-a-uuid"))).isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                .replace("2026-11-30T12:00:00Z", "yesterday"))).isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                .replace("\"aggregateId\":\"" + REG, "\"aggregateId\":\"" + GRP)))
                .isInstanceOf(InvalidEventException.class).hasMessageContaining("aggregateId");
        assertThatThrownBy(() -> parser.parse(json(1, "RegistrationConfirmed", "CONFIRMED", 1)
                .replace("\"aggregateVersion\":1", "\"aggregateVersion\":\"1\"")))
                .isInstanceOf(InvalidEventException.class);
    }

    @Test
    void rejectsGarbage() {
        assertThatThrownBy(() -> parser.parse("not json".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse(new byte[]{(byte) 0xff, (byte) 0xfe, 0x00}))
                .isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse((byte[]) null)).isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse(new byte[0])).isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse("[1,2]")).isInstanceOf(InvalidEventException.class);
        assertThatThrownBy(() -> parser.parse("\"also not an envelope\"")).isInstanceOf(InvalidEventException.class);
    }

    @Test
    void errorMessagesNeverCarryTheParticipantReference() {
        String bad = json(1, "RegistrationConfirmed", "CANCELLED", 1);
        assertThatThrownBy(() -> parser.parse(bad)).message().doesNotContain("sub-1");
    }
}
