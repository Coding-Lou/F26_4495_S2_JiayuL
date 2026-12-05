package conditionalupdate;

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
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(120)
class ConditionalUpdateTest {

    private final SeatRepository repo = new SeatRepository();

    @BeforeEach
    void freshTable() throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement()) {
            s.execute("DROP TABLE IF EXISTS cu_events");
            // No CHECK constraint on purpose, so the naive test can show the corruption it causes.
            // Production keeps a CHECK (seats_taken BETWEEN 0 AND capacity) as a last line of defence.
            s.execute("""
                    CREATE TABLE cu_events (
                        id          BIGINT PRIMARY KEY,
                        capacity    INT    NOT NULL,
                        seats_taken INT    NOT NULL DEFAULT 0,
                        status      TEXT   NOT NULL
                    )""");
        }
    }

    private static void event(long id, int capacity, String status) throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement()) {
            s.executeUpdate("INSERT INTO cu_events (id, capacity, status) VALUES (" + id + ", " + capacity + ", '" + status + "')");
        }
    }

    private static int seatsTaken(long id) throws SQLException {
        try (Connection c = Infra.newConnection(); Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT seats_taken FROM cu_events WHERE id = " + id)) {
            rs.next();
            return rs.getInt(1);
        }
    }

    @Test
    void reservesUntilFullAndThenUpdatesNothing() throws SQLException {
        event(1, 2, "OPEN");
        try (Connection c = Infra.newConnection()) {
            assertThat(repo.tryReserveSeat(c, 1)).isTrue();
            assertThat(repo.tryReserveSeat(c, 1)).isTrue();
            assertThat(repo.tryReserveSeat(c, 1)).isFalse();
        }
        assertThat(seatsTaken(1)).isEqualTo(2);
    }

    @Test
    void aClosedOrUnknownEventIsRejected() throws SQLException {
        event(2, 5, "CLOSED");
        try (Connection c = Infra.newConnection()) {
            assertThat(repo.tryReserveSeat(c, 2)).isFalse();
            assertThat(repo.tryReserveSeat(c, 999)).isFalse();
        }
        assertThat(seatsTaken(2)).isZero();
    }

    @Test
    void releaseNeverGoesBelowZero() throws SQLException {
        event(3, 2, "OPEN");
        try (Connection c = Infra.newConnection()) {
            assertThat(repo.tryReleaseSeat(c, 3)).isFalse();
            assertThat(repo.tryReserveSeat(c, 3)).isTrue();
            assertThat(repo.tryReleaseSeat(c, 3)).isTrue();
            assertThat(repo.tryReleaseSeat(c, 3)).isFalse();
        }
        assertThat(seatsTaken(3)).isZero();
    }

    @Test
    void fiftyConnectionsCompeteForTenSeats() throws Exception {
        event(4, 10, "OPEN");
        int callers = 50;
        ExecutorService pool = Executors.newFixedThreadPool(callers);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<Boolean>> results = new ArrayList<>();
            for (int i = 0; i < callers; i++) {
                results.add(pool.submit(() -> {
                    try (Connection c = Infra.newConnection()) {
                        go.await();
                        return repo.tryReserveSeat(c, 4);
                    }
                }));
            }
            go.countDown();
            int winners = 0;
            for (Future<Boolean> f : results) {
                if (f.get(60, TimeUnit.SECONDS)) winners++;
            }
            assertThat(winners).isEqualTo(10);
            assertThat(seatsTaken(4)).isEqualTo(10);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void theSecondWriterWaitsForTheRowLockThenReEvaluatesTheWhereClause() throws Exception {
        event(5, 1, "OPEN");
        try (Connection a = Infra.newConnection(); Connection b = Infra.newConnection()) {
            a.setAutoCommit(false);
            assertThat(repo.tryReserveSeat(a, 5)).isTrue();          // A holds the row lock, not committed

            CompletableFuture<Boolean> second = CompletableFuture.supplyAsync(() -> {
                try {
                    return repo.tryReserveSeat(b, 5);                // must wait for A
                } catch (SQLException e) {
                    throw new RuntimeException(e);
                }
            });
            Thread.sleep(300);
            assertThat(second).as("B must be blocked by A's row lock").isNotDone();

            a.commit();                                              // B wakes up, re-checks seats_taken < capacity
            assertThat(second.get(10, TimeUnit.SECONDS)).isFalse();
        }
        assertThat(seatsTaken(5)).isEqualTo(1);
    }

    /** Demonstration (always passes): the given naive code loses an update under one interleaving. */
    @Test
    void theNaiveReadThenUpdateLosesAnUpdate() throws SQLException {
        event(6, 1, "OPEN");
        NaiveSeatRepository naive = new NaiveSeatRepository();
        try (Connection a = Infra.newConnection(); Connection b = Infra.newConnection()) {
            int seenByA = naive.readSeatsTaken(a, 6);   // 0: "a seat is free"
            int seenByB = naive.readSeatsTaken(b, 6);   // 0: "a seat is free"
            naive.writeSeatsTaken(a, 6, seenByA + 1);
            naive.writeSeatsTaken(b, 6, seenByB + 1);
            // Both callers were told "yes" for a 1-seat event, yet the row says 1: one update was lost.
            assertThat(seenByA).isZero();
            assertThat(seenByB).isZero();
        }
        assertThat(seatsTaken(6)).isEqualTo(1);
    }
}
