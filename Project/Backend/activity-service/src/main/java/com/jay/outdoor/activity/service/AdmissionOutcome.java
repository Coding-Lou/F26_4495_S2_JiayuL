package com.jay.outdoor.activity.service;

/**
 * Whether a join that ended in a 503 may have changed state. Returned as the {@code outcome}
 * problem property.
 */
public enum AdmissionOutcome {
    /** The admission command may have executed (timeout, connection lost mid-command). Read the status. */
    UNKNOWN,
    /** Nothing was changed; the join can simply be retried later. */
    NOT_EXECUTED
}
