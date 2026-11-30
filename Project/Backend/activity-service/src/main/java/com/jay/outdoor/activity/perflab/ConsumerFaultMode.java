package com.jay.outdoor.activity.perflab;

/** Test-only consumer faults of the Performance and Reliability Lab. */
public enum ConsumerFaultMode {
    /** Normal operation. */
    NONE,
    /** The poll does nothing (no read, no recovery): admissions accumulate as unread lag. */
    PAUSED_BEFORE_READ,
    /** The poll reads new entries (XREADGROUP) but neither processes nor acknowledges them. */
    STOP_AFTER_READ
}
