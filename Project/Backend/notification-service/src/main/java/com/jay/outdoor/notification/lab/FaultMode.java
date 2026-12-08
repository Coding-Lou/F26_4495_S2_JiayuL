package com.jay.outdoor.notification.lab;

/** Fault modes of the Performance Lab (design document section 4.7, lab endpoints only). */
public enum FaultMode {
    NONE,
    /** A retryable failure on each of the next N processing attempts. */
    TRANSIENT_ERROR,
    /** A business-permanent failure on each of the next N processing attempts. */
    PERMANENT_ERROR,
    /** halt(137) after the inbox and effect statements ran but before the commit. */
    CRASH_BEFORE_COMMIT,
    /** halt(137) after the commit but before the Kafka acknowledgment. */
    CRASH_AFTER_COMMIT
}
