package com.jay.outdoor.activity.redis;

/** Outcome of the atomic Redis admission (see {@code redis/admit-group-event.lua}). */
public enum AdmissionResult {
    ADMITTED,
    FULL,
    DUPLICATE,
    /** The seat counter is not loaded. */
    NOT_READY,
    /** The event meta (status and registration window) is not loaded. */
    META_MISSING,
    NOT_OPEN,
    CLOSED,
    CANCELLED
}
