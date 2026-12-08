package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.event.PermanentBusinessException;
import com.jay.outdoor.notification.event.TransientProcessingException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/**
 * A counted fault applied to the next N processing attempts. Always present as a bean (the consumer
 * calls its hooks unconditionally), but it can only be armed through the lab controller, which
 * exists only when {@code notification.perf-lab.enabled=true}. With nothing armed every hook is a
 * single volatile read.
 *
 * <p>Crash faults are deliberately never persisted: the process dies, and the caller arms the fault
 * again after the restart. A crash fault applies to the first record that reaches its hook and is
 * cleared before the process is halted.
 */
@Component
public class FaultInjector {

    private static final Logger log = LoggerFactory.getLogger(FaultInjector.class);
    static final int MAX_COUNT = 1000;
    static final int HALT_STATUS = 137;

    private record Armed(FaultMode mode, AtomicInteger remaining) {
    }

    private final AtomicReference<Armed> armed = new AtomicReference<>();
    private final ProcessHalter halter;

    public FaultInjector(ProcessHalter halter) {
        this.halter = halter;
    }

    public void arm(FaultMode mode, int count) {
        if (mode == null || mode == FaultMode.NONE) {
            armed.set(null);
            return;
        }
        if (count < 1 || count > MAX_COUNT) {
            throw new IllegalArgumentException("count must be between 1 and " + MAX_COUNT);
        }
        int effective = (mode == FaultMode.CRASH_BEFORE_COMMIT || mode == FaultMode.CRASH_AFTER_COMMIT) ? 1 : count;
        armed.set(new Armed(mode, new AtomicInteger(effective)));
        log.warn("Fault armed: mode={} count={}", mode, effective);
    }

    public FaultMode mode() {
        Armed current = armed.get();
        return current == null ? FaultMode.NONE : current.mode();
    }

    public int remaining() {
        Armed current = armed.get();
        return current == null ? 0 : Math.max(0, current.remaining().get());
    }

    /** Before the transaction of an attempt: transient and permanent failures. */
    public void beforeProcessing() {
        Armed current = armed.get();
        if (current == null) {
            return;
        }
        if (current.mode() == FaultMode.TRANSIENT_ERROR && consume(current)) {
            throw new TransientProcessingException("Injected transient failure");
        }
        if (current.mode() == FaultMode.PERMANENT_ERROR && consume(current)) {
            throw new PermanentBusinessException("Injected permanent business failure");
        }
    }

    /** Inside the transaction, after the effect statements and before the commit. */
    public void beforeCommit() {
        crashIf(FaultMode.CRASH_BEFORE_COMMIT);
    }

    /** After the commit and before the Kafka acknowledgment. */
    public void afterCommit() {
        crashIf(FaultMode.CRASH_AFTER_COMMIT);
    }

    private void crashIf(FaultMode mode) {
        Armed current = armed.get();
        if (current == null || current.mode() != mode) {
            return;
        }
        if (consume(current)) {
            log.error("Injected crash {}: halting the process with status {}", mode, HALT_STATUS);
            halter.halt(HALT_STATUS);
        }
    }

    /** Takes one unit of the armed fault; clears the fault when it is used up. */
    private boolean consume(Armed current) {
        int left = current.remaining().decrementAndGet();
        if (left < 0) {
            return false;
        }
        if (left == 0) {
            armed.compareAndSet(current, null);
        }
        return true;
    }
}
