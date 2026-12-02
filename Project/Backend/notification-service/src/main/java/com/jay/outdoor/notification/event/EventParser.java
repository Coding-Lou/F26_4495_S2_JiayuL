package com.jay.outdoor.notification.event;

import org.springframework.stereotype.Component;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.Set;
import java.util.UUID;

/**
 * Parses and validates the Kafka message value into an {@link EventEnvelope}.
 *
 * <p>Compatibility (design document ADR-10): {@code schemaVersion} 1 is the contract and 2 is the
 * additive evolution of it. Unknown fields are ignored on every version (a tolerant reader), so an
 * additive v2 producer never breaks this consumer. Any other version is an
 * {@link UnsupportedSchemaException}; every other violation is an {@link InvalidEventException}.
 * Both are non-retryable and end in the dead-letter topic.
 *
 * <p>The value is normally the JSON envelope object. A JSON string that itself contains the JSON
 * object (what a connector emits when the payload column is passed on as text) is unwrapped once.
 *
 * <p>Exception messages name the offending field but never carry values, so a malformed record
 * cannot leak a participant reference into a log line.
 */
@Component
public class EventParser {

    static final Set<Integer> SUPPORTED_SCHEMA_VERSIONS = Set.of(1, 2);

    private static final JsonMapper MAPPER = JsonMapper.builder().build();

    public EventEnvelope parse(byte[] value) {
        if (value == null || value.length == 0) {
            throw new InvalidEventException("Empty message value");
        }
        return parseNode(readTree(value));
    }

    public EventEnvelope parse(String value) {
        if (value == null || value.isEmpty()) {
            throw new InvalidEventException("Empty message value");
        }
        return parse(value.getBytes(StandardCharsets.UTF_8));
    }

    private static JsonNode readTree(byte[] value) {
        JsonNode root;
        try {
            root = MAPPER.readTree(value);
        } catch (JacksonException e) {
            throw new InvalidEventException("Message value is not valid JSON");
        }
        if (root != null && root.isString()) {
            try {
                root = MAPPER.readTree(root.stringValue());
            } catch (JacksonException e) {
                throw new InvalidEventException("Wrapped message value is not valid JSON");
            }
        }
        return root;
    }

    private EventEnvelope parseNode(JsonNode root) {
        if (root == null || !root.isObject()) {
            throw new InvalidEventException("Envelope is not a JSON object");
        }
        int schemaVersion = schemaVersion(root);
        if (!SUPPORTED_SCHEMA_VERSIONS.contains(schemaVersion)) {
            throw new UnsupportedSchemaException(schemaVersion);
        }

        UUID eventId = uuid(root, "eventId");
        EventType eventType = EventType.fromWireName(text(root, "eventType"));
        String aggregateType = text(root, "aggregateType");
        UUID aggregateId = uuid(root, "aggregateId");
        long aggregateVersion = integer(root, "aggregateVersion");
        if (aggregateVersion < 1) {
            throw new InvalidEventException("aggregateVersion must be at least 1");
        }
        java.time.Instant occurredAt = instant(root, "occurredAt");
        String correlationId = optionalText(root, "correlationId");
        String causationId = optionalText(root, "causationId");

        JsonNode payload = root.path("payload");
        if (!payload.isObject()) {
            throw new InvalidEventException("payload is missing or not an object");
        }
        UUID registrationId = uuid(payload, "registrationId");
        UUID groupEventId = uuid(payload, "groupEventId");
        String participantRef = text(payload, "participantRef");
        String status = text(payload, "status");

        if (!eventType.status().equals(status)) {
            throw new InvalidEventException("payload.status does not match eventType");
        }
        if (!aggregateId.equals(registrationId)) {
            throw new InvalidEventException("aggregateId does not match payload.registrationId");
        }
        return new EventEnvelope(eventId, eventType, aggregateType, aggregateId, aggregateVersion, occurredAt,
                schemaVersion, correlationId, causationId,
                new EventEnvelope.Payload(registrationId, groupEventId, participantRef, status));
    }

    private static int schemaVersion(JsonNode root) {
        JsonNode node = root.path("schemaVersion");
        if (!node.isIntegralNumber() || !node.canConvertToInt()) {
            throw new InvalidEventException("schemaVersion is missing or not an integer");
        }
        return node.intValue();
    }

    private static long integer(JsonNode parent, String field) {
        JsonNode node = parent.path(field);
        if (!node.isIntegralNumber() || !node.canConvertToLong()) {
            throw new InvalidEventException(field + " is missing or not an integer");
        }
        return node.longValue();
    }

    private static String text(JsonNode parent, String field) {
        JsonNode node = parent.path(field);
        if (!node.isString() || node.stringValue().isBlank()) {
            throw new InvalidEventException(field + " is missing or blank");
        }
        return node.stringValue();
    }

    private static String optionalText(JsonNode parent, String field) {
        JsonNode node = parent.path(field);
        if (node.isMissingNode() || node.isNull()) {
            return null;
        }
        if (!node.isString()) {
            throw new InvalidEventException(field + " is not a string");
        }
        return node.stringValue();
    }

    private static UUID uuid(JsonNode parent, String field) {
        String value = text(parent, field);
        try {
            return UUID.fromString(value);
        } catch (IllegalArgumentException e) {
            throw new InvalidEventException(field + " is not a UUID");
        }
    }

    private static java.time.Instant instant(JsonNode parent, String field) {
        String value = text(parent, field);
        try {
            return OffsetDateTime.parse(value).toInstant();
        } catch (DateTimeParseException e) {
            throw new InvalidEventException(field + " is not an ISO-8601 timestamp");
        }
    }
}
