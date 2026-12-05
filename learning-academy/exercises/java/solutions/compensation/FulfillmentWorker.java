package compensation;

import compensation.Ports.Acknowledger;
import compensation.Ports.DeadLetters;
import compensation.Ports.Entry;
import compensation.Ports.FailureRecorder;
import compensation.Ports.Fulfillment;
import compensation.Ports.Outcome;
import compensation.Ports.PermanentFailure;
import compensation.Ports.RetryPolicy;
import compensation.Ports.SeatReleaser;
import compensation.Ports.Sleeper;

import java.time.Duration;

/** Reference solution for ex.retry-compensation (simplified teaching code). */
public final class FulfillmentWorker {

    private final Fulfillment fulfillment;
    private final FailureRecorder recorder;
    private final SeatReleaser releaser;
    private final DeadLetters deadLetters;
    private final Acknowledger acknowledger;
    private final Sleeper sleeper;
    private final RetryPolicy policy;

    public FulfillmentWorker(Fulfillment fulfillment, FailureRecorder recorder, SeatReleaser releaser,
                             DeadLetters deadLetters, Acknowledger acknowledger, Sleeper sleeper,
                             RetryPolicy policy) {
        this.fulfillment = fulfillment;
        this.recorder = recorder;
        this.releaser = releaser;
        this.deadLetters = deadLetters;
        this.acknowledger = acknowledger;
        this.sleeper = sleeper;
        this.policy = policy;
    }

    public Outcome handle(Entry entry) {
        String reason = "RETRIES_EXHAUSTED";
        for (int attempt = 1; attempt <= policy.maxAttempts(); attempt++) {
            try {
                fulfillment.fulfill(entry);
                acknowledger.ack(entry);
                return Outcome.CONFIRMED;
            } catch (PermanentFailure permanent) {
                reason = "PERMANENT";
                break;
            } catch (RuntimeException transientOrUnknown) {
                if (attempt == policy.maxAttempts()) {
                    break;
                }
                try {
                    sleeper.sleep(backoff(attempt));
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    return Outcome.LEFT_PENDING;
                }
            }
        }
        return compensate(entry, reason);
    }

    private Outcome compensate(Entry entry, String reason) {
        try {
            if (!recorder.recordFailure(entry, reason)) {   // 1. durable record first: the user can see FAILED
                acknowledger.ack(entry);                    //    ...unless an earlier delivery already succeeded:
                return Outcome.ALREADY_ACTIVE;              //    then releasing would free a seat someone holds
            }
            if (reason.equals("RETRIES_EXHAUSTED")) {
                deadLetters.publish(entry, reason);         // 2. keep the evidence of an infrastructure problem
            }
            releaser.release(entry);                        // 3. give the admission back (idempotent)
            acknowledger.ack(entry);                        // 4. only now is it safe to forget the entry
            return Outcome.FAILED_COMPENSATED;
        } catch (RuntimeException failurePathFailed) {
            return Outcome.LEFT_PENDING;                    // not acknowledged: redelivery retries the whole path
        }
    }

    /** initial * 2^(attempt-1), capped. attempt is the number of the attempt that just failed. */
    private Duration backoff(int attempt) {
        long factor = 1L << Math.min(attempt - 1, 30);
        Duration d = policy.initialBackoff().multipliedBy(factor);
        return d.compareTo(policy.maxBackoff()) > 0 ? policy.maxBackoff() : d;
    }
}
