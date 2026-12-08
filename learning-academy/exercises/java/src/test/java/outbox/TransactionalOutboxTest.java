package outbox;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.junit.jupiter.Testcontainers;
import outbox.OutboxSupport.FaultHook;
import outbox.OutboxSupport.OutboxMessage;
import support.Infra;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(120)
class TransactionalOutboxTest {

    @BeforeEach
    void schema() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            OutboxSupport.createSchema(c);
        }
    }

    private static long count(String sql) throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement(); ResultSet rs = s.executeQuery(sql)) {
            rs.next();
            return rs.getLong(1);
        }
    }

    private static List<String> events(UUID registrationId) throws SQLException {
        List<String> out = new ArrayList<>();
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT type, aggregate_version FROM ob_outbox WHERE aggregate_id = '"
                     + registrationId + "' ORDER BY seq")) {
            while (rs.next()) out.add(rs.getString(1) + "@" + rs.getLong(2));
        }
        return out;
    }

    @Test
    void aConfirmationWritesTheStateAndExactlyOneEvent() throws SQLException {
        RegistrationService service = new RegistrationService(Infra::newConnection, FaultHook.NONE);
        UUID id = service.confirm(42, "alice");

        assertThat(count("SELECT count(*) FROM ob_registrations WHERE status = 'CONFIRMED'")).isEqualTo(1);
        assertThat(events(id)).containsExactly("RegistrationConfirmed@1");
        assertThat(count("SELECT count(*) FROM ob_outbox WHERE aggregate_type = 'Registration' AND payload LIKE '%alice%'"))
                .isEqualTo(1);
    }

    @Test
    void aCrashBetweenTheTwoWritesLeavesNeither() throws SQLException {
        RegistrationService service = new RegistrationService(Infra::newConnection, () -> {
            throw new IllegalStateException("simulated crash after the state change");
        });
        assertThatThrownBy(() -> service.confirm(42, "bob")).isInstanceOf(IllegalStateException.class);

        assertThat(count("SELECT count(*) FROM ob_registrations")).isZero();
        assertThat(count("SELECT count(*) FROM ob_outbox")).isZero();
    }

    @Test
    void aCancellationWritesVersionTwoOnlyOnARealTransition() throws SQLException {
        RegistrationService service = new RegistrationService(Infra::newConnection, FaultHook.NONE);
        UUID id = service.confirm(42, "carol");

        assertThat(service.cancel(id)).isTrue();
        assertThat(service.cancel(id)).as("already cancelled: no transition").isFalse();
        assertThat(service.cancel(UUID.randomUUID())).as("unknown registration").isFalse();
        assertThat(events(id)).containsExactly("RegistrationConfirmed@1", "RegistrationCancelled@2");
    }

    @Test
    void aFailedCancellationRollsBackTheStateChangeToo() throws SQLException {
        UUID id = new RegistrationService(Infra::newConnection, FaultHook.NONE).confirm(42, "dave");
        RegistrationService failing = new RegistrationService(Infra::newConnection, () -> {
            throw new IllegalStateException("crash");
        });
        assertThatThrownBy(() -> failing.cancel(id)).isInstanceOf(IllegalStateException.class);
        assertThat(count("SELECT count(*) FROM ob_registrations WHERE status = 'CONFIRMED'")).isEqualTo(1);
        assertThat(events(id)).containsExactly("RegistrationConfirmed@1");
    }

    @Test
    void theDatabaseRejectsASecondEventForTheSameTransition() throws SQLException {
        UUID id = new RegistrationService(Infra::newConnection, FaultHook.NONE).confirm(42, "erin");
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement()) {
            assertThatThrownBy(() -> s.executeUpdate("""
                    INSERT INTO ob_outbox (id, aggregate_type, aggregate_id, type, payload, aggregate_version)
                    VALUES ('%s', 'Registration', '%s', 'RegistrationConfirmed', '{}', 1)""".formatted(UUID.randomUUID(), id)))
                    .isInstanceOf(SQLException.class)
                    .satisfies(e -> assertThat(((SQLException) e).getSQLState()).isEqualTo("23505"));
        }
    }

    @Test
    void theRelayPublishesInCommitOrderAndOnlyOnce() throws SQLException {
        RegistrationService service = new RegistrationService(Infra::newConnection, FaultHook.NONE);
        UUID a = service.confirm(1, "u1");
        UUID b = service.confirm(1, "u2");
        service.cancel(a);

        List<OutboxMessage> sent = new CopyOnWriteArrayList<>();
        OutboxRelay relay = new OutboxRelay(Infra::newConnection, sent::add);
        assertThat(relay.publishPending(10)).isEqualTo(3);
        assertThat(sent).extracting(m -> m.aggregateId() + ":" + m.type()).containsExactly(
                a + ":RegistrationConfirmed", b + ":RegistrationConfirmed", a + ":RegistrationCancelled");
        assertThat(relay.publishPending(10)).isZero();
        assertThat(count("SELECT count(*) FROM ob_outbox WHERE published_at IS NULL")).isZero();
    }

    @Test
    void anUnconfirmedPublishIsRetriedWithTheSameEventIdAndOrderIsKept() throws SQLException {
        RegistrationService service = new RegistrationService(Infra::newConnection, FaultHook.NONE);
        service.confirm(1, "u1");
        service.confirm(1, "u2");
        service.confirm(1, "u3");

        List<UUID> brokerSaw = new CopyOnWriteArrayList<>();
        AtomicInteger calls = new AtomicInteger();
        OutboxRelay flaky = new OutboxRelay(Infra::newConnection, m -> {
            brokerSaw.add(m.id());                                  // the broker got it...
            if (calls.incrementAndGet() == 2) {
                throw new IllegalStateException("ack lost");        // ...but the relay never learned that
            }
        });
        assertThat(flaky.publishPending(10)).isEqualTo(1);          // stops at the failure, does not skip ahead

        OutboxRelay healthy = new OutboxRelay(Infra::newConnection, m -> brokerSaw.add(m.id()));
        assertThat(healthy.publishPending(10)).isEqualTo(2);

        assertThat(brokerSaw).hasSize(4);
        assertThat(brokerSaw.get(1)).as("at-least-once: the same event id twice").isEqualTo(brokerSaw.get(2));
        assertThat(brokerSaw.stream().distinct().count()).isEqualTo(3);
    }
}
