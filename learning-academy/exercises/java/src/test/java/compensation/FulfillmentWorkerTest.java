package compensation;

import compensation.Ports.Entry;
import compensation.Ports.Outcome;
import compensation.Ports.PermanentFailure;
import compensation.Ports.RetryPolicy;
import compensation.Ports.TransientFailure;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;

@Timeout(10)
class FulfillmentWorkerTest {

    private static final Entry ENTRY = new Entry("1700000000000-0", "alice");
    private static final RetryPolicy POLICY = new RetryPolicy(4, Duration.ofMillis(100), Duration.ofMillis(300));

    /** Records every collaborator call, in order, as a short string. */
    private final List<String> calls = new ArrayList<>();
    private RuntimeException recordFails;
    private boolean alreadyActive;
    private RuntimeException releaseFails;
    private boolean interruptSleep;

    @AfterEach
    void clearInterrupt() {
        Thread.interrupted();
    }

    private FulfillmentWorker worker(Supplier<RuntimeException> nextFailure) {
        return new FulfillmentWorker(
                e -> {
                    calls.add("fulfill");
                    RuntimeException f = nextFailure.get();
                    if (f != null) throw f;
                },
                (e, reason) -> {
                    calls.add("record " + reason);
                    if (recordFails != null) throw recordFails;
                    return !alreadyActive;
                },
                e -> {
                    calls.add("release");
                    if (releaseFails != null) throw releaseFails;
                },
                (e, reason) -> calls.add("deadLetter " + reason),
                e -> calls.add("ack"),
                d -> {
                    calls.add("sleep " + d.toMillis());
                    if (interruptSleep) throw new InterruptedException();
                },
                POLICY);
    }

    private static Supplier<RuntimeException> failures(RuntimeException... sequence) {
        List<RuntimeException> list = new ArrayList<>(List.of(sequence));
        return () -> list.isEmpty() ? null : list.remove(0);
    }

    private static Supplier<RuntimeException> always(Supplier<RuntimeException> f) {
        return f;
    }

    @Test
    void aSuccessIsAcknowledgedAndNothingIsCompensated() {
        assertThat(worker(failures()).handle(ENTRY)).isEqualTo(Outcome.CONFIRMED);
        assertThat(calls).containsExactly("fulfill", "ack");
    }

    @Test
    void transientFailuresAreRetriedWithGrowingBackoffUntilSuccess() {
        Outcome outcome = worker(failures(new TransientFailure("deadlock"), new TransientFailure("timeout"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.CONFIRMED);
        assertThat(calls).containsExactly("fulfill", "sleep 100", "fulfill", "sleep 200", "fulfill", "ack");
    }

    @Test
    void exhaustedRetriesCompensateInOrderAndTheBackoffIsCapped() {
        Outcome outcome = worker(always(() -> new TransientFailure("db down"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.FAILED_COMPENSATED);
        assertThat(calls).containsExactly(
                "fulfill", "sleep 100", "fulfill", "sleep 200", "fulfill", "sleep 300", "fulfill",
                "record RETRIES_EXHAUSTED", "deadLetter RETRIES_EXHAUSTED", "release", "ack");
    }

    @Test
    void anUnknownExceptionIsRetriedButStillBounded() {
        Outcome outcome = worker(always(() -> new IllegalStateException("surprise"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.FAILED_COMPENSATED);
        assertThat(calls.stream().filter(c -> c.equals("fulfill")).count()).isEqualTo(4);
    }

    @Test
    void aPermanentFailureIsNeverRetriedAndIsNotDeadLettered() {
        Outcome outcome = worker(failures(new PermanentFailure("event cancelled"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.FAILED_COMPENSATED);
        assertThat(calls).containsExactly("fulfill", "record PERMANENT", "release", "ack");
    }

    @Test
    void whenAnEarlierDeliveryAlreadySucceededNothingIsCompensated() {
        alreadyActive = true;
        Outcome outcome = worker(failures(new PermanentFailure("closed"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.ALREADY_ACTIVE);
        assertThat(calls).containsExactly("fulfill", "record PERMANENT", "ack");
    }

    @Test
    void whenEvenTheFailureRecordCannotBeWrittenTheEntryStaysPending() {
        recordFails = new IllegalStateException("db still down");
        Outcome outcome = worker(failures(new PermanentFailure("closed"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.LEFT_PENDING);
        assertThat(calls).containsExactly("fulfill", "record PERMANENT");
    }

    @Test
    void aFailedReleaseIsNotAcknowledged() {
        releaseFails = new IllegalStateException("redis down");
        Outcome outcome = worker(failures(new PermanentFailure("full"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.LEFT_PENDING);
        assertThat(calls).containsExactly("fulfill", "record PERMANENT", "release");
    }

    @Test
    void anInterruptedBackoffKeepsTheFlagAndLeavesTheEntryPending() {
        interruptSleep = true;
        Outcome outcome = worker(failures(new TransientFailure("timeout"))).handle(ENTRY);
        assertThat(outcome).isEqualTo(Outcome.LEFT_PENDING);
        assertThat(Thread.currentThread().isInterrupted()).isTrue();
        assertThat(calls).containsExactly("fulfill", "sleep 100");
    }

    @Test
    void oneAttemptPolicyNeverSleeps() {
        FulfillmentWorker w = new FulfillmentWorker(
                e -> { calls.add("fulfill"); throw new TransientFailure("x"); },
                (e, r) -> calls.add("record " + r), e -> calls.add("release"),
                (e, r) -> calls.add("deadLetter " + r), e -> calls.add("ack"),
                d -> calls.add("sleep " + d.toMillis()),
                new RetryPolicy(1, Duration.ofMillis(100), Duration.ofMillis(300)));
        assertThat(w.handle(ENTRY)).isEqualTo(Outcome.FAILED_COMPENSATED);
        assertThat(calls).doesNotContain("sleep 100");
    }
}
