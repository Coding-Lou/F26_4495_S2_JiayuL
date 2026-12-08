package com.jay.outdoor.notification.event;

/** The registration lifecycle facts this consumer understands, with the status each one implies. */
public enum EventType {

    REGISTRATION_CONFIRMED("RegistrationConfirmed", "CONFIRMED", "CONFIRMATION"),
    REGISTRATION_CANCELLED("RegistrationCancelled", "CANCELLED", "CANCELLATION");

    private final String wireName;
    private final String status;
    private final String intentType;

    EventType(String wireName, String status, String intentType) {
        this.wireName = wireName;
        this.status = status;
        this.intentType = intentType;
    }

    public String wireName() {
        return wireName;
    }

    /** The registration status the payload must carry for this event type. */
    public String status() {
        return status;
    }

    /** The notification intent created for this event type. */
    public String intentType() {
        return intentType;
    }

    public static EventType fromWireName(String value) {
        for (EventType type : values()) {
            if (type.wireName.equals(value)) {
                return type;
            }
        }
        throw new InvalidEventException("Unknown eventType");
    }
}
