package idempotent;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * GIVEN: stands in for the Redis side (the admission that happened before the work item was queued).
 * Releasing gives the Redis seat back. It must be called ONLY when the database will never hold a seat
 * for this admission (for example: the event turned out to be full).
 */
public final class AdmissionLedger {

    private final AtomicInteger releases = new AtomicInteger();

    public void release(String participant) {
        releases.incrementAndGet();
    }

    public int releases() {
        return releases.get();
    }
}
