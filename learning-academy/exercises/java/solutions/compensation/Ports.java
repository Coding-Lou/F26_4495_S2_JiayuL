package compensation;

import java.time.Duration;

/**
 * GIVEN: the collaborators of the worker, as small interfaces so tests can record every call.
 * In the real system these are the database transaction, the Redis release script, the dead-letter
 * stream and XACK.
 */
public final class Ports {

    private Ports() {
    }

    /** One queued work item (a stream entry). */
    public record Entry(String id, String participant) {
    }

    /** Retryable: a deadlock, a timeout, a dropped connection... */
    public static final class TransientFailure extends RuntimeException {
        public TransientFailure(String message) {
            super(message);
        }
    }

    /** Not retryable: the event was cancelled, the window closed, the data is invalid... */
    public static final class PermanentFailure extends RuntimeException {
        public PermanentFailure(String message) {
            super(message);
        }
    }

    public enum Outcome {
        /** Fulfilled and acknowledged. */
        CONFIRMED,
        /** Failure recorded, admission released, acknowledged (dead-lettered when retries were exhausted). */
        FAILED_COMPENSATED,
        /** The failure record found an active registration (an earlier delivery succeeded): acknowledged, no compensation. */
        ALREADY_ACTIVE,
        /** Something in the failure path itself failed: NOT acknowledged, recovery will retry the entry. */
        LEFT_PENDING
    }

    public record RetryPolicy(int maxAttempts, Duration initialBackoff, Duration maxBackoff) {
        public RetryPolicy {
            if (maxAttempts < 1) throw new IllegalArgumentException("maxAttempts must be >= 1");
        }
    }

    public interface Fulfillment { void fulfill(Entry e); }
    /** Returns true when a FAILED record was written, false when the participant already holds an active registration. */
    public interface FailureRecorder { boolean recordFailure(Entry e, String reason); }
    public interface SeatReleaser { void release(Entry e); }      // idempotent in the real system
    public interface DeadLetters { void publish(Entry e, String reason); }
    public interface Acknowledger { void ack(Entry e); }
    public interface Sleeper { void sleep(Duration d) throws InterruptedException; }
}
