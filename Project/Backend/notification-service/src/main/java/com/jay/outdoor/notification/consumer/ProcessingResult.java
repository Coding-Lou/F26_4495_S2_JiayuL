package com.jay.outdoor.notification.consumer;

/**
 * Result of one committed processing attempt.
 *
 * @param duplicate      the inbox already knew the event; no effect was applied
 * @param projectionRows rows inserted or updated in {@code registration_projection} (0 for a stale event)
 * @param intentRows     notification intent rows inserted
 */
public record ProcessingResult(boolean duplicate, int projectionRows, int intentRows) {

    public static ProcessingResult duplicateEvent() {
        return new ProcessingResult(true, 0, 0);
    }
}
