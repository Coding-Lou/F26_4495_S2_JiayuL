package com.jay.outdoor.activity.events;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Meters of the domain outbox. Labels are bounded: only the event type (two values). Never an event,
 * registration or participant id. Nothing is registered while the feature is disabled.
 *
 * <ul>
 *   <li>{@code otc.events.outbox.committed{type}}: rows whose transaction COMMITTED (counted after commit)</li>
 *   <li>{@code otc.events.outbox.insert.failures}: outbox inserts that threw (the transition then rolled back)</li>
 *   <li>{@code otc.events.outbox.rows}: rows currently in the table, refreshed periodically</li>
 *   <li>{@code otc.events.outbox.oldest.age.seconds}: age of the oldest retained row, refreshed periodically</li>
 *   <li>{@code otc.events.outbox.cleanup.deleted}: rows removed by the retention cleanup</li>
 * </ul>
 */
@Component
public class DomainOutboxMetrics {

    private final Map<RegistrationEventType, Counter> committed = new EnumMap<>(RegistrationEventType.class);
    private final Counter insertFailures;
    private final Counter cleanupDeleted;
    private final AtomicLong rows = new AtomicLong();
    private final AtomicReference<Instant> oldest = new AtomicReference<>();
    private final java.time.Clock clock;

    public DomainOutboxMetrics(MeterRegistry registry, DomainOutboxProperties properties, java.time.Clock clock) {
        this.clock = clock;
        if (!properties.enabled()) {
            this.insertFailures = null;
            this.cleanupDeleted = null;
            return;
        }
        for (RegistrationEventType type : RegistrationEventType.values()) {
            committed.put(type, Counter.builder("otc.events.outbox.committed")
                    .description("Domain outbox rows committed with their registration transition")
                    .tag("type", type.eventType()).register(registry));
        }
        this.insertFailures = Counter.builder("otc.events.outbox.insert.failures")
                .description("Domain outbox inserts that failed (the registration transition rolled back with them)")
                .register(registry);
        this.cleanupDeleted = Counter.builder("otc.events.outbox.cleanup.deleted")
                .description("Domain outbox rows deleted by the retention cleanup")
                .register(registry);
        Gauge.builder("otc.events.outbox.rows", rows, AtomicLong::get)
                .description("Rows in the domain outbox table, as of the last periodic refresh")
                .register(registry);
        Gauge.builder("otc.events.outbox.oldest.age.seconds", this, DomainOutboxMetrics::oldestAgeSeconds)
                .description("Age of the oldest retained domain outbox row, as of the last periodic refresh")
                .register(registry);
    }

    void committed(RegistrationEventType type) {
        Counter c = committed.get(type);
        if (c != null) {
            c.increment();
        }
    }

    void insertFailed() {
        if (insertFailures != null) {
            insertFailures.increment();
        }
    }

    void cleanupDeleted(long n) {
        if (cleanupDeleted != null && n > 0) {
            cleanupDeleted.increment(n);
        }
    }

    void tableStats(long rowCount, Instant oldestCreatedAt) {
        rows.set(rowCount);
        oldest.set(oldestCreatedAt);
    }

    /** Computed from the last refreshed oldest timestamp, so it keeps growing between refreshes when nothing is deleted. */
    double oldestAgeSeconds() {
        Instant at = oldest.get();
        return at == null ? 0.0 : Math.max(0.0, (clock.millis() - at.toEpochMilli()) / 1000.0);
    }
}
