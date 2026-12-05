package concurrencytest;

import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

import java.time.Duration;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Timeout(30)
class DeterministicConcurrencyTest {

    @Test
    void theRunnerRunsEveryTaskAtTheSameTimeOnDistinctThreads() throws Exception {
        int n = 16;
        // Every task waits for all the others: this only completes if all n run concurrently.
        CyclicBarrier allInside = new CyclicBarrier(n);
        Set<String> threadNames = ConcurrentHashMap.newKeySet();
        List<Integer> results = ConcurrentRunner.runTogether(n, () -> {
            threadNames.add(Thread.currentThread().getName());
            allInside.await(5, TimeUnit.SECONDS);
            return 1;
        }, Duration.ofSeconds(10));
        assertThat(results).hasSize(n).containsOnly(1);
        assertThat(threadNames).hasSize(n);
    }

    @Test
    void aTaskFailureIsReportedWithItsCause() {
        assertThatThrownBy(() -> ConcurrentRunner.runTogether(4, () -> {
            throw new IllegalArgumentException("boom");
        }, Duration.ofSeconds(5)))
                .isInstanceOf(ConcurrentRunner.TaskFailed.class)
                .hasCauseInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aStuckTaskTimesOutAndIsInterruptedInsteadOfHangingTheBuild() {
        AtomicBoolean interrupted = new AtomicBoolean();
        long start = System.nanoTime();
        assertThatThrownBy(() -> ConcurrentRunner.runTogether(2, () -> {
            try {
                Thread.sleep(60_000);
            } catch (InterruptedException e) {
                interrupted.set(true);
            }
            return 0;
        }, Duration.ofMillis(300))).isInstanceOf(TimeoutException.class);
        assertThat(Duration.ofNanos(System.nanoTime() - start)).isLessThan(Duration.ofSeconds(5));
        long waitUntil = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
        while (!interrupted.get() && System.nanoTime() < waitUntil) Thread.onSpinWait();
        assertThat(interrupted).as("the runner shut its threads down").isTrue();
    }

    @RepeatedTest(20)
    void theForcedInterleavingOversellsTheBrokenStoreEveryTime() throws Exception {
        LostUpdateScenario.Outcome o = LostUpdateScenario.run(new CheckThenActSeats(1));
        assertThat(o.aReserved()).isTrue();
        assertThat(o.bReserved()).isTrue();
        assertThat(o.holders()).as("two holders for one seat").isEqualTo(2);
        assertThat(o.available()).isZero();
    }

    @RepeatedTest(20)
    void theSameInterleavingCannotOversellTheCasStore() throws Exception {
        LostUpdateScenario.Outcome o = LostUpdateScenario.run(new CasSeats(1));
        assertThat(o.bReserved()).as("B ran first and won").isTrue();
        assertThat(o.aReserved()).as("A's compare-and-set saw the change").isFalse();
        assertThat(o.holders()).isEqualTo(1);
        assertThat(o.available()).isZero();
    }
}
