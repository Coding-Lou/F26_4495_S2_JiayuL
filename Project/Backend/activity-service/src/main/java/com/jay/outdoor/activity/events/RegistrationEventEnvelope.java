package com.jay.outdoor.activity.events;

import java.time.Instant;
import java.util.UUID;

/**
 * Event envelope, schema version 1 (docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md section 4.5). It is the
 * {@code payload} column of the domain outbox and, after Debezium's outbox router, the Kafka value.
 *
 * <p>{@code participantRef} is the pseudonymous identity-provider subject; no name, e-mail or token
 * is ever part of an envelope. Unknown fields must be ignored by readers (additive evolution).
 */
public record RegistrationEventEnvelope(
        UUID eventId,
        String eventType,
        String aggregateType,
        String aggregateId,
        long aggregateVersion,
        Instant occurredAt,
        int schemaVersion,
        String correlationId,
        String causationId,
        Payload payload
) {

    public static final String AGGREGATE_TYPE = "Registration";
    public static final int SCHEMA_VERSION = 1;

    public record Payload(UUID registrationId, UUID groupEventId, String participantRef, String status) {
    }
}
