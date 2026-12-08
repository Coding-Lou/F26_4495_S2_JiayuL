package com.jay.outdoor.notification.support;

import com.jay.outdoor.notification.event.EventEnvelope;
import com.jay.outdoor.notification.event.EventType;

import java.time.Instant;
import java.util.UUID;

/** Builders for synthetic test events. */
public final class Events {

    private Events() {
    }

    public static EventEnvelope confirmed(UUID eventId, UUID registrationId, UUID groupEventId, long version) {
        return build(eventId, EventType.REGISTRATION_CONFIRMED, registrationId, groupEventId, version);
    }

    public static EventEnvelope cancelled(UUID eventId, UUID registrationId, UUID groupEventId, long version) {
        return build(eventId, EventType.REGISTRATION_CANCELLED, registrationId, groupEventId, version);
    }

    private static EventEnvelope build(UUID eventId, EventType type, UUID registrationId, UUID groupEventId,
                                       long version) {
        return new EventEnvelope(eventId, type, "Registration", registrationId, version, Instant.now().minusMillis(5), 1,
                UUID.randomUUID().toString(), null,
                new EventEnvelope.Payload(registrationId, groupEventId, "lab-user-test", type.status()));
    }

    /** The JSON the producer writes for an event (schema version 1). */
    public static String json(EventEnvelope e) {
        return "{\"eventId\":\"" + e.eventId() + "\",\"eventType\":\"" + e.eventType().wireName() + "\","
                + "\"aggregateType\":\"Registration\",\"aggregateId\":\"" + e.aggregateId() + "\","
                + "\"aggregateVersion\":" + e.aggregateVersion() + ",\"occurredAt\":\"" + e.occurredAt() + "\","
                + "\"schemaVersion\":" + e.schemaVersion() + ",\"correlationId\":\"" + e.correlationId() + "\","
                + "\"causationId\":null,\"payload\":{\"registrationId\":\"" + e.payload().registrationId() + "\","
                + "\"groupEventId\":\"" + e.payload().groupEventId() + "\",\"participantRef\":\""
                + e.payload().participantRef() + "\",\"status\":\"" + e.payload().status() + "\"}}";
    }
}
