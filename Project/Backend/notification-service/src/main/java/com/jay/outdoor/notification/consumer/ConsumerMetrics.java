package com.jay.outdoor.notification.consumer;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Consumer meters. Labels are bounded enums only; event ids, registration ids and participant
 * references never appear in a label.
 *
 * <ul>
 *   <li>{@code otc.consumer.events{outcome}}: processed, duplicate, failed (one per failed attempt),
 *       dlt (a record published to the dead-letter topic), invalid (rejected by the parser)</li>
 *   <li>{@code otc.consumer.effects.committed{effect}}: projection and intent rows really written,
 *       counted after the transaction committed</li>
 *   <li>{@code otc.consumer.processing.duration}: wall time of one processing attempt</li>
 *   <li>{@code otc.consumer.lag.commit_to_effect}: business commit time minus the envelope's
 *       {@code occurredAt}. {@code occurredAt} is the producer's application clock, so this is a lower
 *       bound of the true latency and is affected by clock skew between hosts (clamped at 0)</li>
 *   <li>{@code otc.consumer.retries}: processing attempts that were redeliveries of a failed record</li>
 *   <li>{@code otc.consumer.rebalances{event}}: partitions assigned / revoked callbacks</li>
 * </ul>
 */
@Component
public class ConsumerMetrics {

    public enum Outcome {
        PROCESSED, DUPLICATE, FAILED, DLT, INVALID;

        String tag() {
            return name().toLowerCase(java.util.Locale.ROOT);
        }
    }

    private final Map<Outcome, Counter> outcomes = new EnumMap<>(Outcome.class);
    private final Counter projectionEffects;
    private final Counter intentEffects;
    private final Counter retries;
    private final Counter rebalancesAssigned;
    private final Counter rebalancesRevoked;
    private final Timer processing;
    private final Timer lag;
    private final AtomicLong inboxRows = new AtomicLong();

    public ConsumerMetrics(MeterRegistry registry) {
        for (Outcome outcome : Outcome.values()) {
            outcomes.put(outcome, Counter.builder("otc.consumer.events").tag("outcome", outcome.tag())
                    .description("Events by processing outcome").register(registry));
        }
        projectionEffects = Counter.builder("otc.consumer.effects.committed").tag("effect", "projection")
                .description("Business effects committed to the database").register(registry);
        intentEffects = Counter.builder("otc.consumer.effects.committed").tag("effect", "intent")
                .description("Business effects committed to the database").register(registry);
        retries = Counter.builder("otc.consumer.retries")
                .description("Processing attempts that redeliver a previously failed record").register(registry);
        rebalancesAssigned = Counter.builder("otc.consumer.rebalances").tag("event", "assigned")
                .description("Consumer group rebalance callbacks").register(registry);
        rebalancesRevoked = Counter.builder("otc.consumer.rebalances").tag("event", "revoked")
                .description("Consumer group rebalance callbacks").register(registry);
        processing = Timer.builder("otc.consumer.processing.duration")
                .description("Duration of one processing attempt (parse excluded, database transaction included)")
                .publishPercentileHistogram().register(registry);
        lag = Timer.builder("otc.consumer.lag.commit_to_effect")
                .description("Business commit time minus the envelope occurredAt (producer clock; a lower bound)")
                .publishPercentileHistogram().register(registry);
        io.micrometer.core.instrument.Gauge.builder("otc.consumer.inbox.rows", inboxRows, AtomicLong::get)
                .description("Rows in the inbox table, refreshed periodically").register(registry);
    }

    public void outcome(Outcome outcome) {
        outcomes.get(outcome).increment();
    }

    public void effects(int projectionRows, int intentRows) {
        if (projectionRows > 0) {
            projectionEffects.increment(projectionRows);
        }
        if (intentRows > 0) {
            intentEffects.increment(intentRows);
        }
    }

    public void retry() {
        retries.increment();
    }

    public void rebalance(boolean assigned) {
        (assigned ? rebalancesAssigned : rebalancesRevoked).increment();
    }

    public void processingDuration(Duration duration) {
        processing.record(duration);
    }

    public void commitToEffect(Instant occurredAt, Instant committedAt) {
        Duration d = Duration.between(occurredAt, committedAt);
        lag.record(d.isNegative() ? Duration.ZERO : d);
    }

    public void inboxRows(long rows) {
        inboxRows.set(rows);
    }

    public double count(Outcome outcome) {
        return outcomes.get(outcome).count();
    }
}
