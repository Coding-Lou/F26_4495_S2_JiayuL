package com.jay.outdoor.activity.perflab;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

/**
 * Holds the current lab fault. Exists only when {@code activity.perf-lab.enabled=true}. A fault
 * reverts to {@link ConsumerFaultMode#NONE} by itself after {@code activity.perf-lab.auto-reset}
 * (default 300 s), so a forgotten fault cannot persist. Exported as {@code groupevent.perf.fault}
 * (tag {@code mode}, value 1 while that fault is active, for the two fault modes).
 */
@Component
@ConditionalOnProperty(prefix = "activity.perf-lab", name = "enabled", havingValue = "true")
public class PerfLabFaultSwitch implements ConsumerFaultGate {

    private static final Logger log = LoggerFactory.getLogger(PerfLabFaultSwitch.class);

    private final Clock clock;
    private final Duration autoReset;
    private volatile State state = new State(ConsumerFaultMode.NONE, null);

    private record State(ConsumerFaultMode mode, Instant expiresAt) {
    }

    public PerfLabFaultSwitch(Clock clock, MeterRegistry meters,
                              @Value("${activity.perf-lab.auto-reset:300s}") Duration autoReset) {
        this.clock = clock;
        this.autoReset = autoReset.isNegative() || autoReset.isZero() ? Duration.ofSeconds(300) : autoReset;
        for (ConsumerFaultMode faultMode : ConsumerFaultMode.values()) {
            if (faultMode != ConsumerFaultMode.NONE) {
                Gauge.builder("groupevent.perf.fault", this, s -> s.mode() == faultMode ? 1 : 0)
                        .description("1 while a Performance Lab consumer fault is active")
                        .tag("mode", faultMode.name())
                        .register(meters);
            }
        }
        log.warn("Performance Lab fault switch is ENABLED (test-only; faults auto-reset after {})", this.autoReset);
    }

    @Override
    public ConsumerFaultMode mode() {
        State current = state;
        if (current.expiresAt() != null && !clock.instant().isBefore(current.expiresAt())) {
            synchronized (this) {
                if (state == current) {
                    state = new State(ConsumerFaultMode.NONE, null);
                    log.warn("Performance Lab fault {} expired and was reset", current.mode());
                }
            }
            return state.mode();
        }
        return current.mode();
    }

    /** The instant the current fault reverts, or null when no fault is active. */
    public Instant autoResetAt() {
        mode();
        return state.expiresAt();
    }

    public Duration autoReset() {
        return autoReset;
    }

    public void set(ConsumerFaultMode mode) {
        State next = mode == ConsumerFaultMode.NONE
                ? new State(ConsumerFaultMode.NONE, null)
                : new State(mode, clock.instant().plus(autoReset));
        state = next;
        log.warn("Performance Lab consumer fault set to {}", mode);
    }
}
