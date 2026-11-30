package com.jay.outdoor.activity.service;

import java.util.UUID;

public class RedisAdmissionUnavailableException extends RuntimeException {
    private final AdmissionOutcome outcome;

    /** A join: the admission command may have executed before the failure, so the outcome is UNKNOWN. */
    public RedisAdmissionUnavailableException(UUID eventId, Throwable cause) {
        this(eventId, cause, AdmissionOutcome.UNKNOWN);
    }

    private RedisAdmissionUnavailableException(UUID eventId, Throwable cause, AdmissionOutcome outcome) {
        super("Redis admission is unavailable for event " + eventId, cause);
        this.outcome = outcome;
    }

    /** A status read: it changes nothing, so no join outcome is reported. */
    public static RedisAdmissionUnavailableException forRead(UUID eventId, Throwable cause) {
        return new RedisAdmissionUnavailableException(eventId, cause, null);
    }

    /** UNKNOWN for a join; null for a read-only request. */
    public AdmissionOutcome getOutcome() {
        return outcome;
    }
}
