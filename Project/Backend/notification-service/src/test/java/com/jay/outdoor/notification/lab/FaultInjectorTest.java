package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.event.PermanentBusinessException;
import com.jay.outdoor.notification.event.TransientProcessingException;
import com.jay.outdoor.notification.support.SimulatedHalt;
import org.junit.jupiter.api.Test;

import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class FaultInjectorTest {

    private final AtomicInteger halts = new AtomicInteger();
    private final FaultInjector faults = new FaultInjector(status -> {
        halts.incrementAndGet();
        throw new SimulatedHalt(status);
    });

    @Test
    void nothingArmedDoesNothing() {
        faults.beforeProcessing();
        faults.beforeCommit();
        faults.afterCommit();
        assertThat(faults.mode()).isEqualTo(FaultMode.NONE);
    }

    @Test
    void transientErrorAppliesToTheNextNAttemptsOnly() {
        faults.arm(FaultMode.TRANSIENT_ERROR, 2);
        assertThatThrownBy(faults::beforeProcessing).isInstanceOf(TransientProcessingException.class);
        assertThat(faults.remaining()).isEqualTo(1);
        assertThatThrownBy(faults::beforeProcessing).isInstanceOf(TransientProcessingException.class);
        faults.beforeProcessing();
        assertThat(faults.mode()).isEqualTo(FaultMode.NONE);
    }

    @Test
    void permanentErrorThrowsTheBusinessException() {
        faults.arm(FaultMode.PERMANENT_ERROR, 1);
        assertThatThrownBy(faults::beforeProcessing).isInstanceOf(PermanentBusinessException.class);
        faults.beforeProcessing();
    }

    @Test
    void crashBeforeCommitHaltsOnceThenClearsItself() {
        faults.arm(FaultMode.CRASH_BEFORE_COMMIT, 50);
        faults.afterCommit();
        faults.beforeProcessing();
        assertThat(halts).hasValue(0);
        assertThatThrownBy(faults::beforeCommit).isInstanceOf(SimulatedHalt.class)
                .extracting(e -> ((SimulatedHalt) e).status()).isEqualTo(137);
        assertThat(faults.mode()).isEqualTo(FaultMode.NONE);
        faults.beforeCommit();
        assertThat(halts).hasValue(1);
    }

    @Test
    void crashAfterCommitHaltsOnlyAfterCommit() {
        faults.arm(FaultMode.CRASH_AFTER_COMMIT, 1);
        faults.beforeCommit();
        assertThatThrownBy(faults::afterCommit).isInstanceOf(SimulatedHalt.class);
        faults.afterCommit();
        assertThat(halts).hasValue(1);
    }

    @Test
    void countIsBounded() {
        assertThatThrownBy(() -> faults.arm(FaultMode.TRANSIENT_ERROR, 1001)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> faults.arm(FaultMode.TRANSIENT_ERROR, 0)).isInstanceOf(IllegalArgumentException.class);
        faults.arm(FaultMode.NONE, 0);
    }
}
