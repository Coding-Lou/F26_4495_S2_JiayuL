package inbox;

import inbox.InboxSupport.FaultHook;
import inbox.InboxSupport.HandleResult;
import inbox.InboxSupport.RegistrationEvent;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.junit.jupiter.Testcontainers;
import support.Infra;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(120)
class TransactionalInboxTest {

    private final UUID registration = UUID.randomUUID();
    private InboxProcessor processor;

    @BeforeEach
    void schema() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            InboxSupport.createSchema(c);
        }
        processor = new InboxProcessor(Infra::newConnection, "notifications", FaultHook.NONE);
    }

    private static long count(String sql) throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getLong(1);
        }
    }

    private String projection() throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT status, version FROM ib_projection WHERE registration_id = '" + registration + "'")) {
            return rs.next() ? rs.getString(1) + "@" + rs.getLong(2) : "none";
        }
    }

    private RegistrationEvent confirmed() {
        return new RegistrationEvent(UUID.randomUUID(), registration, "CONFIRMED", 1);
    }

    private RegistrationEvent cancelled() {
        return new RegistrationEvent(UUID.randomUUID(), registration, "CANCELLED", 2);
    }

    @Test
    void oneEventWritesInboxProjectionAndIntentTogether() throws SQLException {
        assertThat(processor.handle(confirmed())).isEqualTo(HandleResult.APPLIED);
        assertThat(count("SELECT count(*) FROM ib_inbox")).isEqualTo(1);
        assertThat(projection()).isEqualTo("CONFIRMED@1");
        assertThat(count("SELECT count(*) FROM ib_intents WHERE kind = 'NOTIFY_CONFIRMED'")).isEqualTo(1);
    }

    @Test
    void theSameEventIdTwiceIsOneEffect() throws SQLException {
        RegistrationEvent e = confirmed();
        assertThat(processor.handle(e)).isEqualTo(HandleResult.APPLIED);
        assertThat(processor.handle(e)).isEqualTo(HandleResult.DUPLICATE);
        assertThat(count("SELECT count(*) FROM ib_intents")).isEqualTo(1);
    }

    @Test
    void thirtyConcurrentDeliveriesOfOneEventProduceExactlyOneEffect() throws Exception {
        RegistrationEvent e = confirmed();
        int deliveries = 30;
        ExecutorService pool = Executors.newFixedThreadPool(deliveries);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<HandleResult>> fs = new ArrayList<>();
            for (int i = 0; i < deliveries; i++) {
                fs.add(pool.submit(() -> {
                    go.await();
                    return processor.handle(e);
                }));
            }
            go.countDown();
            List<HandleResult> results = new ArrayList<>();
            for (Future<HandleResult> f : fs) results.add(f.get(60, TimeUnit.SECONDS));
            Map<HandleResult, Long> byResult = results.stream().collect(Collectors.groupingBy(r -> r, Collectors.counting()));
            assertThat(byResult.get(HandleResult.APPLIED)).isEqualTo(1);
            assertThat(byResult.get(HandleResult.DUPLICATE)).isEqualTo(deliveries - 1);
            assertThat(count("SELECT count(*) FROM ib_intents")).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void anOlderVersionArrivingLaterNeverOverwritesNewerState() throws SQLException {
        RegistrationEvent v1 = confirmed();
        RegistrationEvent v2 = cancelled();
        assertThat(processor.handle(v2)).isEqualTo(HandleResult.APPLIED);
        assertThat(processor.handle(v1)).isEqualTo(HandleResult.STALE);

        assertThat(projection()).isEqualTo("CANCELLED@2");
        assertThat(count("SELECT count(*) FROM ib_intents WHERE kind = 'NOTIFY_CONFIRMED'")).as("no stale intent").isZero();
        assertThat(processor.handle(v1)).as("the stale event is recorded, so it is a duplicate now").isEqualTo(HandleResult.DUPLICATE);
    }

    @Test
    void inOrderDeliveryAdvancesThroughEveryVersion() throws SQLException {
        assertThat(processor.handle(confirmed())).isEqualTo(HandleResult.APPLIED);
        assertThat(processor.handle(cancelled())).isEqualTo(HandleResult.APPLIED);
        assertThat(projection()).isEqualTo("CANCELLED@2");
        assertThat(count("SELECT count(*) FROM ib_intents")).isEqualTo(2);
    }

    @Test
    void aCrashBeforeCommitRollsEverythingBackAndTheRedeliveryApplies() throws SQLException {
        RegistrationEvent e = confirmed();
        InboxProcessor crashing = new InboxProcessor(Infra::newConnection, "notifications", () -> {
            throw new IllegalStateException("crash before commit");
        });
        assertThatThrownBy(() -> crashing.handle(e)).isInstanceOf(IllegalStateException.class);
        assertThat(count("SELECT count(*) FROM ib_inbox")).isZero();
        assertThat(projection()).isEqualTo("none");
        assertThat(count("SELECT count(*) FROM ib_intents")).isZero();

        assertThat(processor.handle(e)).isEqualTo(HandleResult.APPLIED);
        assertThat(count("SELECT count(*) FROM ib_intents")).isEqualTo(1);
    }
}
