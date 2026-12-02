package com.jay.outdoor.activity.events;

/**
 * The registration lifecycle facts that are published. The aggregate version is the position of the
 * fact in the life of one registration (CONFIRMED is the first, CANCELLED the second), so a consumer
 * can ignore an older fact that arrives after a newer one.
 */
public enum RegistrationEventType {

    CONFIRMED("RegistrationConfirmed", 1, "CONFIRMED"),
    CANCELLED("RegistrationCancelled", 2, "CANCELLED");

    private final String eventType;
    private final long aggregateVersion;
    private final String status;

    RegistrationEventType(String eventType, long aggregateVersion, String status) {
        this.eventType = eventType;
        this.aggregateVersion = aggregateVersion;
        this.status = status;
    }

    /** The {@code eventType} of the envelope and the {@code type} column of the outbox. */
    public String eventType() {
        return eventType;
    }

    public long aggregateVersion() {
        return aggregateVersion;
    }

    /** The registration status after the transition, carried in the payload. */
    public String status() {
        return status;
    }
}
