package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.client.TrailCatalogClient;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.support.ReadFixtures;
import com.jay.outdoor.activity.support.TestPostgres;
import com.jay.outdoor.activity.support.TestRedis;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;

import javax.sql.DataSource;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

/**
 * Base of the read-cache integration tests: real PostgreSQL and Redis (Testcontainers), the read
 * cache ENABLED, and the background relay and sweep OFF so tests run them by hand and stay
 * deterministic. Individual stacks ({@link ReadCacheStack}) stand in for application instances.
 */
@SpringBootTest(properties = {
        "activity.registration.poller.enabled=false",
        "activity.registration.consumer.min-idle=0ms",
        "activity.read-cache.enabled=true",
        "activity.read-cache.relay.poll-enabled=false",
        "activity.read-cache.reconcile.enabled=false"
})
@AutoConfigureMockMvc
public abstract class AbstractReadCacheTest {

    @ServiceConnection
    static final PostgreSQLContainer postgres = TestPostgres.INSTANCE;

    @ServiceConnection(name = "redis")
    static final GenericContainer<?> redis = TestRedis.INSTANCE;

    @MockitoBean
    protected JwtDecoder jwtDecoder;

    @MockitoBean
    protected TrailCatalogClient trailCatalogClient;

    @Autowired
    protected DataSource dataSource;
    @Autowired
    protected PlatformTransactionManager tx;
    @Autowired
    protected JdbcTemplate jdbc;
    @Autowired
    protected GroupEventRepository events;
    @Autowired
    protected EventRegistrationRepository registrations;

    protected ReadFixtures fixtures;
    private final List<ReadCacheStack> stacks = new ArrayList<>();
    private ExecutorService pool;

    @BeforeEach
    void readCacheBase() {
        // Spring's ServletTestExecutionListener gives the test thread one "request" for the whole test,
        // so L0 would memoize every read of the test. These tests exercise L1 and below: no request.
        org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();
        when(trailCatalogClient.trailExists(any(UUID.class))).thenReturn(true);
        fixtures = new ReadFixtures(events, registrations, jdbc);
        pool = Executors.newCachedThreadPool();
    }

    @AfterEach
    void readCacheTeardown() {
        pool.shutdownNow();
        stacks.forEach(ReadCacheStack::close);
        stacks.clear();
    }

    /** One application instance's worth of read cache, sharing this test's PostgreSQL and Redis. */
    protected ReadCacheStack stack(ReadCacheTestProps props) {
        return register(ReadCacheStack.create(dataSource, tx, props.build(), false));
    }

    protected ReadCacheStack stack(ReadCacheProperties props, boolean subscribe) {
        return register(ReadCacheStack.create(dataSource, tx, props, subscribe));
    }

    protected ReadCacheStack stack(ReadCacheStack sibling, boolean subscribe) {
        return register(ReadCacheStack.create(dataSource, tx, sibling.props, subscribe));
    }

    protected ReadCacheStack stack(javax.sql.DataSource other, ReadCacheTestProps props) {
        return register(ReadCacheStack.create(other, tx, props.build(), false));
    }

    private ReadCacheStack register(ReadCacheStack s) {
        stacks.add(s);
        return s;
    }

    protected <T> Future<T> async(Callable<T> task) {
        return pool.submit(task);
    }

    protected ExecutorService pool() {
        return pool;
    }

    /** A new OPEN event (revision 1, seats 0), starting in a month. */
    protected GroupEvent newEvent(String title) {
        Instant start = Instant.now().plus(30, ChronoUnit.DAYS);
        return fixtures.event(title, start, start.plus(4, ChronoUnit.HOURS));
    }

    /** Runs the outbox relay of {@code s} until the outbox is empty (earlier tests leave rows behind). */
    protected void drain(ReadCacheStack s) {
        int guard = 0;
        while (s.relay.runOnce() > 0 && guard++ < 1000) {
            // keep going
        }
    }

    /** Inserts an event with a chosen id (the entity always generates its own). */
    protected void insertEvent(UUID id, String title) {
        Instant start = Instant.now().plus(30, ChronoUnit.DAYS);
        jdbc.update("""
                INSERT INTO group_events (id, organizer_subject, trail_id, title, description, capacity, starts_at,
                    ends_at, status, registration_opens_at, registration_closes_at)
                VALUES (?, 'organizer', '11111111-1111-1111-1111-111111111111', ?, 'd', 10, ?, ?, 'OPEN', ?, ?)""",
                id, title, java.sql.Timestamp.from(start), java.sql.Timestamp.from(start.plus(4, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(start.minus(72, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(start.minus(1, ChronoUnit.HOURS)));
    }

    protected long revisionOf(UUID id) {
        return jdbc.queryForObject("SELECT revision FROM group_events WHERE id = ?", Long.class, id);
    }

    protected static void await(String what, java.util.function.BooleanSupplier condition) {
        com.jay.outdoor.activity.support.Eventually.await(what, java.time.Duration.ofSeconds(10), condition);
    }
}
