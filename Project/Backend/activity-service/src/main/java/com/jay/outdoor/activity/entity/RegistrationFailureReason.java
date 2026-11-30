package com.jay.outdoor.activity.entity;

import com.jay.outdoor.activity.service.EventJoinReason;

/**
 * Why a queued registration permanently failed. Stored in {@code event_registrations.failure_reason}
 * and returned as {@code reason} by the status endpoint. Never carries exception text.
 */
public enum RegistrationFailureReason {
    CANCELLED,
    NOT_OPEN,
    CLOSED,
    FULL,
    EVENT_NOT_FOUND,
    PROCESSING_FAILED;

    public static RegistrationFailureReason from(EventJoinReason reason) {
        return switch (reason) {
            case CANCELLED -> CANCELLED;
            case NOT_OPEN -> NOT_OPEN;
            case CLOSED -> CLOSED;
            case FULL -> FULL;
        };
    }
}
