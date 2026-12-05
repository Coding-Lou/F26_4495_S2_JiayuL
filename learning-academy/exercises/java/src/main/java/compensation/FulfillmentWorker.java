package compensation;

import compensation.Ports.Acknowledger;
import compensation.Ports.DeadLetters;
import compensation.Ports.Entry;
import compensation.Ports.FailureRecorder;
import compensation.Ports.Fulfillment;
import compensation.Ports.Outcome;
import compensation.Ports.RetryPolicy;
import compensation.Ports.SeatReleaser;
import compensation.Ports.Sleeper;

/**
 * Exercise ex.retry-compensation.
 *
 * handle(entry) rules:
 *  1. Call fulfillment.fulfill(entry) up to policy.maxAttempts() times. Success -> ack -> CONFIRMED.
 *  2. A TransientFailure, or any other unexpected RuntimeException, is retried. Before attempt n+1 sleep
 *     initialBackoff * 2^(n-1), capped at maxBackoff. Never sleep after the last attempt.
 *  3. A PermanentFailure is never retried.
 *  4. Terminal failure. reason is "PERMANENT" or "RETRIES_EXHAUSTED". In THIS order:
 *       a. recordFailure(entry, reason). If it returns false, the participant already holds an active
 *          registration (an earlier delivery succeeded): ack and return ALREADY_ACTIVE - never compensate.
 *       b. only for RETRIES_EXHAUSTED: deadLetters.publish(entry, reason) (a permanent business failure is
 *          an expected outcome, not an incident, so it is not dead-lettered);
 *       c. releaser.release(entry);
 *       d. ack(entry) -> FAILED_COMPENSATED.
 *  5. If any step of (4) throws, stop immediately and return LEFT_PENDING without acknowledging.
 *     (Safe because every step is idempotent and an unacknowledged entry is redelivered.)
 *  6. If the sleep is interrupted: restore the interrupt flag and return LEFT_PENDING.
 *
 * Simplification: the real consumer does not sleep in a loop. It leaves a failed entry pending and lets
 * pending-entry recovery retry it later (the wait grows with the stream's delivery count). Retries are
 * in-process here so you can focus on classification and the compensation order.
 */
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
        // TODO 1: attempt loop with classification (PermanentFailure vs everything else)
        // TODO 2: exponential backoff with a cap, no sleep after the last attempt, interrupt handling
        // TODO 3: the terminal compensation sequence; any exception in it -> LEFT_PENDING (no ack)
        throw new UnsupportedOperationException("TODO: implement handle");
    }
}
