package com.jay.outdoor.notification.event;

import java.time.Instant;
import java.util.UUID;

/**
 * The event envelope (design document section 4.5). Immutable and already validated: a value of
 * this type always has every required field. {@code participantRef} is a pseudonymous identity
 * provider subject; it must never be logged or used as a metric label.
 */
public record EventEnvelope(
        UUID eventId,
        EventType eventType,
        String aggregateType,
        UUID aggregateId,
        long aggregateVersion,
        Instant occurredAt,
        int schemaVersion,
        String correlationId,
        String causationId,
        Payload payload) {

    public record Payload(UUID registrationId, UUID groupEventId, String participantRef, String status) {
    }
}
