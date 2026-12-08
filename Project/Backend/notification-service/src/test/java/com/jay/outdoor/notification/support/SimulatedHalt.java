package com.jay.outdoor.notification.support;

/**
 * Stands in for {@code Runtime.halt(137)} in tests. It is an {@link Error}, not an exception: like a
 * process death it must not be caught by retry or rollback-and-continue logic, it ends the consumer
 * thread, and the surrounding transaction template rolls the open transaction back as the lost
 * connection would.
 */
public class SimulatedHalt extends Error {

    private final int status;

    public SimulatedHalt(int status) {
        super("simulated halt " + status, null, false, false);
        this.status = status;
    }

    public int status() {
        return status;
    }
}
