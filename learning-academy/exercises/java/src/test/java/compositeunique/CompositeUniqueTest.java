package compositeunique;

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
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(120)
class CompositeUniqueTest {

    private final RegistrationDao dao = new RegistrationDao();

    @BeforeEach
    void schema() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            RegistrationSchema.create(c);
        }
    }

    private static long count(String where) throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT count(*) FROM cu_registrations WHERE " + where)) {
            rs.next();
            return rs.getLong(1);
        }
    }

    @Test
    void theSameParticipantCannotHoldTwoActiveRegistrations() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            assertThat(dao.register(c, 1, "alice")).isEqualTo(RegisterResult.CREATED);
            assertThat(dao.register(c, 1, "alice")).isEqualTo(RegisterResult.DUPLICATE);
        }
        assertThat(count("event_id = 1 AND participant = 'alice'")).isEqualTo(1);
    }

    @Test
    void otherParticipantsAndOtherEventsDoNotCollide() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            assertThat(dao.register(c, 1, "alice")).isEqualTo(RegisterResult.CREATED);
            assertThat(dao.register(c, 1, "bob")).isEqualTo(RegisterResult.CREATED);
            assertThat(dao.register(c, 2, "alice")).isEqualTo(RegisterResult.CREATED);
        }
        assertThat(count("true")).isEqualTo(3);
    }

    @Test
    void aCancelledParticipantCanRegisterAgainAndHistoryIsKept() throws SQLException {
        try (Connection c = Infra.newConnection()) {
            assertThat(dao.register(c, 1, "alice")).isEqualTo(RegisterResult.CREATED);
            assertThat(dao.cancel(c, 1, "alice")).isTrue();
            assertThat(dao.cancel(c, 1, "alice")).isFalse();
            assertThat(dao.register(c, 1, "alice")).isEqualTo(RegisterResult.CREATED);
        }
        assertThat(count("participant = 'alice' AND status = 'CANCELLED'")).isEqualTo(1);
        assertThat(count("participant = 'alice' AND status = 'CONFIRMED'")).isEqualTo(1);
    }

    @Test
    void historyRowsAreNotConstrained() throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement()) {
            s.executeUpdate("INSERT INTO cu_registrations (event_id, participant, status) VALUES (1, 'carol', 'FAILED')");
            s.executeUpdate("INSERT INTO cu_registrations (event_id, participant, status) VALUES (1, 'carol', 'FAILED')");
            s.executeUpdate("INSERT INTO cu_registrations (event_id, participant, status) VALUES (1, 'carol', 'CANCELLED')");
        }
        assertThat(count("participant = 'carol'")).isEqualTo(3);
    }

    @Test
    void theDatabaseEnforcesTheRuleEvenWithoutTheDao() throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement()) {
            s.executeUpdate("INSERT INTO cu_registrations (event_id, participant, status) VALUES (7, 'dave', 'PENDING')");
            assertThatThrownBy(() -> s.executeUpdate(
                    "INSERT INTO cu_registrations (event_id, participant, status) VALUES (7, 'dave', 'CONFIRMED')"))
                    .isInstanceOf(SQLException.class)
                    .satisfies(e -> assertThat(((SQLException) e).getSQLState()).isEqualTo("23505"));
        }
    }

    @Test
    void twentyConcurrentRegistrationsOfOneParticipantCreateOneActiveRow() throws Exception {
        int callers = 20;
        ExecutorService pool = Executors.newFixedThreadPool(callers);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<RegisterResult>> results = new ArrayList<>();
            for (int i = 0; i < callers; i++) {
                results.add(pool.submit(() -> {
                    try (Connection c = Infra.newConnection()) {
                        go.await();
                        return dao.register(c, 9, "erin");
                    }
                }));
            }
            go.countDown();
            int created = 0;
            int duplicates = 0;
            for (Future<RegisterResult> f : results) {
                if (f.get(60, TimeUnit.SECONDS) == RegisterResult.CREATED) created++;
                else duplicates++;
            }
            assertThat(created).isEqualTo(1);
            assertThat(duplicates).isEqualTo(19);
            assertThat(count("event_id = 9 AND participant = 'erin'")).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }
}
