package com.jay.outdoor.activity.redis;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.List;
import java.util.function.DoubleSupplier;
import java.util.function.LongSupplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

/**
 * Observability gauges of the registration stream: {@code groupevent.stream.length} (XLEN),
 * {@code groupevent.stream.lag} (entries not yet delivered to the consumer group, from
 * {@code XINFO GROUPS}) and {@code groupevent.stream.dlq.length} (XLEN of the dead-letter stream).
 *
 * <p>Redis is read lazily on a scrape and at most once per {@link #REFRESH_INTERVAL_NANOS}, however
 * many gauges or scrapes ask, so metrics never add per-request Redis load. A failed read keeps the
 * previous value. Before the first successful read a gauge is NaN (unknown, never a fake zero).
 * {@code lag} is skipped when Redis does not report it (Redis before 7.0, or after entries were
 * deleted from the middle of the stream, where {@code XINFO} returns nil).
 */
@Component
public class GroupEventStreamMetrics {

    private static final Logger log = LoggerFactory.getLogger(GroupEventStreamMetrics.class);
    static final long REFRESH_INTERVAL_NANOS = 1_000_000_000L;

    /**
     * Read-only: returns the group's {@code lag} from XINFO GROUPS, -1 when Redis reports it as nil
     * (old Redis, or entries were deleted from the middle of the stream) and -2 when the stream or
     * group does not exist.
     */
    private static final DefaultRedisScript<Long> GROUP_LAG_SCRIPT = new DefaultRedisScript<>("""
            local ok, groups = pcall(redis.call, 'XINFO', 'GROUPS', KEYS[1])
            if not ok then return -2 end
            for _, group in ipairs(groups) do
              local name, lag = nil, nil
              for i = 1, #group, 2 do
                if group[i] == 'name' then name = group[i + 1] elseif group[i] == 'lag' then lag = group[i + 1] end
              end
              if name == ARGV[1] then
                if lag then return lag end
                return -1
              end
            end
            return -2
            """, Long.class);

    private final StringRedisTemplate redis;
    private final GroupEventSeatStore seatStore;
    private final LongSupplier nanoTime;

    private final Object lock = new Object();
    private volatile double length = Double.NaN;
    private volatile double lag = Double.NaN;
    private volatile double dlqLength = Double.NaN;
    private long lastRefreshNanos;
    private boolean everRefreshed;

    @Autowired
    public GroupEventStreamMetrics(StringRedisTemplate redis, GroupEventSeatStore seatStore, MeterRegistry meters) {
        this(redis, seatStore, meters, System::nanoTime);
    }

    GroupEventStreamMetrics(StringRedisTemplate redis, GroupEventSeatStore seatStore, MeterRegistry meters,
                            LongSupplier nanoTime) {
        this.redis = redis;
        this.seatStore = seatStore;
        this.nanoTime = nanoTime;
        Gauge.builder("groupevent.stream.length", this, m -> m.value(() -> m.length))
                .description("Entries in the registration stream (XLEN)").register(meters);
        Gauge.builder("groupevent.stream.lag", this, m -> m.value(() -> m.lag))
                .description("Stream entries not yet delivered to the consumer group (XINFO GROUPS lag)")
                .register(meters);
        Gauge.builder("groupevent.stream.dlq.length", this, m -> m.value(() -> m.dlqLength))
                .description("Entries in the dead-letter stream (XLEN)").register(meters);
    }

    private double value(DoubleSupplier current) {
        refreshIfStale();
        return current.getAsDouble();
    }

    private void refreshIfStale() {
        synchronized (lock) {
            long now = nanoTime.getAsLong();
            if (everRefreshed && now - lastRefreshNanos < REFRESH_INTERVAL_NANOS) {
                return;
            }
            refreshLocked();
            lastRefreshNanos = nanoTime.getAsLong();
            everRefreshed = true;
        }
    }

    /** Forces a read now (tests). */
    void refreshNow() {
        synchronized (lock) {
            refreshLocked();
            lastRefreshNanos = nanoTime.getAsLong();
            everRefreshed = true;
        }
    }

    private void refreshLocked() {
        try {
            Long streamLength = redis.opsForStream().size(seatStore.streamKey());
            length = streamLength == null ? 0 : streamLength;
        } catch (RuntimeException e) {
            logFailure("length", e);
        }
        try {
            Long dlq = redis.opsForStream().size(seatStore.deadLetterKey());
            dlqLength = dlq == null ? 0 : dlq;
        } catch (RuntimeException e) {
            logFailure("dlq", e);
        }
        try {
            Long reported = groupLag();
            if (reported != null) {
                lag = reported;
            }
        } catch (RuntimeException e) {
            logFailure("lag", e);
        }
    }

    /** Lag of the consumer group, or null when Redis does not report it (or stream/group absent). */
    private Long groupLag() {
        Long reported = redis.execute(GROUP_LAG_SCRIPT, List.of(seatStore.streamKey()),
                GroupEventRegistrationConsumer.GROUP);
        return reported == null || reported < 0 ? null : reported;
    }

    private static void logFailure(String what, RuntimeException e) {
        log.debug("Stream metric '{}' not refreshed, keeping the previous value: cause={}",
                what, e.getClass().getSimpleName());
    }
}
