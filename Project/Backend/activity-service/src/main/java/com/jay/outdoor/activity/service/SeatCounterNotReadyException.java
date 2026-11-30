package com.jay.outdoor.activity.service;

import java.util.UUID;

public class SeatCounterNotReadyException extends RuntimeException {
    public SeatCounterNotReadyException(UUID eventId) {
        super("Seat counter is not ready for event " + eventId);
    }

    /** The admission script refused before changing anything. */
    public AdmissionOutcome getOutcome() {
        return AdmissionOutcome.NOT_EXECUTED;
    }
}
