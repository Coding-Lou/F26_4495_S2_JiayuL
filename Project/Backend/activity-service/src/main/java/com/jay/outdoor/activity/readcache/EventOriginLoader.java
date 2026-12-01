package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.entity.GroupEventStatus;
import io.micrometer.core.instrument.Timer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import javax.sql.DataSource;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.util.OptionalInt;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * L3: the PostgreSQL origin. One focused, parameterized statement per load, DTO projection (no JPA
 * entity, no lazy graph, no N+1), explicit query timeout.
 *
 * <p>The payload and its {@code revision} come from the SAME row in ONE statement, so they are one
 * committed observation: a cached payload can never be labelled with a revision it does not have.
 *
 * <p>Every load takes a permit of a per-JVM bulkhead ({@code origin.max-concurrent}, deliberately
 * below the connection pool size) so that a Redis outage or a stampede cannot take every database
 * connection away from the registration path. When no permit frees up within
 * {@code origin.acquire-timeout} the load is refused with {@link CacheOriginSaturatedException}.
 * Metrics count a load only when a statement was really sent.
 */
@Component
public class EventOriginLoader {

    private static final String DETAIL_SQL = """
            SELECT id, trail_id, title, description, capacity, starts_at, ends_at,
                   registration_opens_at, registration_closes_at, status, created_at, revision
            FROM group_events WHERE id = ?""";

    private final JdbcTemplate jdbc;
    private final Semaphore bulkhead;
    private final ReadCacheProperties properties;
    private final ReadCacheMetrics metrics;
    private final Clock clock;

    @Autowired
    public EventOriginLoader(DataSource dataSource, ReadCacheProperties properties,
                             ReadCacheMetrics metrics, Clock clock) {
        this.jdbc = new JdbcTemplate(dataSource);
        this.jdbc.setQueryTimeout((int) Math.max(1, properties.origin().queryTimeout().toSeconds()));
        this.bulkhead = new Semaphore(properties.origin().maxConcurrent());
        this.properties = properties;
        this.metrics = metrics;
        this.clock = clock;
    }

    /** The event as a positive envelope, or a negative envelope when it does not exist. */
    public CacheEnvelope loadDetail(UUID id) {
        return withPermit(() -> {
            Timer.Sample sample = metrics.originStart(ReadCacheMetrics.RESOURCE_DETAIL);
            try {
                return jdbc.query(DETAIL_SQL, rs -> {
                    long now = clock.millis();
                    return rs.next() ? CacheEnvelope.positive(id, rs.getLong("revision"), now, map(rs))
                            : CacheEnvelope.negative(id, now);
                }, id);
            } finally {
                metrics.originStop(sample, ReadCacheMetrics.RESOURCE_DETAIL);
            }
        });
    }

    /** {@code seats_taken}: the volatile counter, read on its own. */
    public OptionalInt loadSeats(UUID id) {
        return withPermit(() -> {
            Timer.Sample sample = metrics.originStart(ReadCacheMetrics.RESOURCE_SEATS);
            try {
                return jdbc.query("SELECT seats_taken FROM group_events WHERE id = ?",
                        rs -> rs.next() ? OptionalInt.of(rs.getInt(1)) : OptionalInt.empty(), id);
            } finally {
                metrics.originStop(sample, ReadCacheMetrics.RESOURCE_SEATS);
            }
        });
    }

    /** The current revision (re-initialising a lost fence); empty when the event does not exist. */
    public OptionalLong loadRevision(UUID id) {
        return withPermit(() -> {
            Timer.Sample sample = metrics.originStart("event_revision");
            try {
                return jdbc.query("SELECT revision FROM group_events WHERE id = ?",
                        rs -> rs.next() ? OptionalLong.of(rs.getLong(1)) : OptionalLong.empty(), id);
            } finally {
                metrics.originStop(sample, "event_revision");
            }
        });
    }

    /** The bulkhead itself: runs {@code load} holding one origin permit. Public so tests can occupy permits. */
    public <T> T withPermit(java.util.function.Supplier<T> load) {
        boolean acquired;
        try {
            acquired = bulkhead.tryAcquire(properties.origin().acquireTimeout().toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            metrics.fallbackRejected();
            throw new CacheOriginSaturatedException();
        }
        if (!acquired) {
            metrics.fallbackRejected();
            throw new CacheOriginSaturatedException();
        }
        try {
            return load.get();
        } finally {
            bulkhead.release();
        }
    }

    /** Origin loads running right now (tests and the lab). */
    public int activeLoads() {
        return properties.origin().maxConcurrent() - bulkhead.availablePermits();
    }

    private static EventDetailStatic map(ResultSet rs) throws SQLException {
        return new EventDetailStatic(
                rs.getObject("id", UUID.class),
                rs.getObject("trail_id", UUID.class),
                rs.getString("title"),
                rs.getString("description"),
                rs.getInt("capacity"),
                rs.getObject("starts_at", OffsetDateTime.class).toInstant(),
                rs.getObject("ends_at", OffsetDateTime.class).toInstant(),
                rs.getObject("registration_opens_at", OffsetDateTime.class).toInstant(),
                rs.getObject("registration_closes_at", OffsetDateTime.class).toInstant(),
                GroupEventStatus.valueOf(rs.getString("status")),
                rs.getObject("created_at", OffsetDateTime.class).toInstant());
    }
}
