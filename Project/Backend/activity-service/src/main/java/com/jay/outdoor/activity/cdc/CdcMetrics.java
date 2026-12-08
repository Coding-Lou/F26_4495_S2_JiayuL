package com.jay.outdoor.activity.cdc;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;

import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

/**
 * Meters of the CDC cache-invalidation consumer. Labels are bounded: {@code op} (c, r, u, d, none,
 * unknown), {@code outcome} (applied, noop, irrelevant, tombstone, invalid) and {@code stage}
 * (parse, redis, publish, unexpected, dlt). Never an event id, a revision or a key.
 *
 * <ul>
 *   <li>{@code otc.cdc.records{op,outcome}}</li>
 *   <li>{@code otc.cdc.latency.commit_to_received}: database commit ({@code source.ts_ms}) to this consumer receiving the record</li>
 *   <li>{@code otc.cdc.latency.commit_to_fence}: database commit to the Redis fence having advanced</li>
 *   <li>{@code otc.cdc.processing.duration}: time spent applying one record</li>
 *   <li>{@code otc.cdc.failures{stage}}, {@code otc.cdc.retries}, {@code otc.cdc.dlt}</li>
 *   <li>{@code otc.cdc.consumer.running}: 1 while the listener container is running</li>
 * </ul>
 *
 * <p>The two latency timers subtract {@code source.ts_ms}, a wall-clock millisecond timestamp taken on the
 * PostgreSQL/connector side, from this JVM's clock. Clock skew between those hosts is NOT corrected: a
 * skewed host shifts every sample by the same offset (a negative difference is recorded as zero).
 */
public class CdcMetrics {

    private final MeterRegistry registry;
    private final AtomicLong applied = new AtomicLong();
    private final AtomicLong noop = new AtomicLong();
    private final AtomicLong irrelevant = new AtomicLong();
    private final AtomicLong tombstones = new AtomicLong();
    private final AtomicLong invalid = new AtomicLong();
    private final AtomicLong retries = new AtomicLong();
    private final AtomicLong dlt = new AtomicLong();
    private final AtomicLong lastAppliedAtMs = new AtomicLong();
    private final AtomicBoolean retrying = new AtomicBoolean();

    public CdcMetrics(MeterRegistry registry, Supplier<Boolean> running) {
        this.registry = registry;
        Gauge.builder("otc.cdc.consumer.running", () -> Boolean.TRUE.equals(running.get()) ? 1.0 : 0.0)
                .description("1 while the CDC cache-invalidation listener container is running")
                .register(registry);
    }

    /** The running gauge follows the listener container of the given registry and id. */
    public static Supplier<Boolean> runningOf(KafkaListenerEndpointRegistry endpoints, String listenerId) {
        return () -> {
            MessageListenerContainer container = endpoints.getListenerContainer(listenerId);
            return container != null && container.isRunning();
        };
    }

    // ---- records -----------------------------------------------------------------------------

    void record(String op, String outcome) {
        registry.counter("otc.cdc.records", "op", op, "outcome", outcome).increment();
        switch (outcome) {
            case "applied" -> {
                applied.incrementAndGet();
                lastAppliedAtMs.set(System.currentTimeMillis());
            }
            case "noop" -> {
                noop.incrementAndGet();
                lastAppliedAtMs.set(System.currentTimeMillis());
            }
            case "irrelevant" -> irrelevant.incrementAndGet();
            case "tombstone" -> tombstones.incrementAndGet();
            case "invalid" -> invalid.incrementAndGet();
            default -> {
            }
        }
        retrying.set(false);
    }

    void commitToReceived(long millis) {
        timer("otc.cdc.latency.commit_to_received", "Database commit of the change to this consumer receiving the record")
                .record(Duration.ofMillis(Math.max(0, millis)));
    }

    void commitToFence(long millis) {
        timer("otc.cdc.latency.commit_to_fence", "Database commit of the change to the Redis fence having advanced")
                .record(Duration.ofMillis(Math.max(0, millis)));
    }

    void processing(Duration d) {
        timer("otc.cdc.processing.duration", "Time spent applying one CDC record").record(d);
    }

    // ---- failures ----------------------------------------------------------------------------

    void failure(String stage) {
        registry.counter("otc.cdc.failures", "stage", stage).increment();
    }

    void retry() {
        registry.counter("otc.cdc.retries").increment();
        retries.incrementAndGet();
        retrying.set(true);
    }

    void deadLettered() {
        registry.counter("otc.cdc.dlt").increment();
        dlt.incrementAndGet();
        retrying.set(false);
    }

    private Timer timer(String name, String description) {
        return Timer.builder(name).description(description)
                .publishPercentileHistogram()
                .minimumExpectedValue(Duration.ofMillis(1))
                .maximumExpectedValue(Duration.ofSeconds(60))
                .register(registry);
    }

    // ---- state (health indicator and the lab endpoint) ----------------------------------------

    /** True while the current record is being retried (Redis down or an unexpected failure). */
    public boolean retrying() {
        return retrying.get();
    }

    public Map<String, Object> counters() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("applied", applied.get());
        out.put("noop", noop.get());
        out.put("irrelevant", irrelevant.get());
        out.put("tombstones", tombstones.get());
        out.put("invalid", invalid.get());
        out.put("retries", retries.get());
        out.put("deadLettered", dlt.get());
        out.put("retrying", retrying.get());
        long last = lastAppliedAtMs.get();
        out.put("lastAppliedAgeMs", last == 0 ? null : System.currentTimeMillis() - last);
        return out;
    }
}
