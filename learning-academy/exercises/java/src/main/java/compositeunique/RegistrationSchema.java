package compositeunique;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;

/**
 * Exercise ex.composite-unique, part 1: the schema.
 *
 * Business rule: a participant may hold at most ONE active registration per event. Active means
 * status CONFIRMED or PENDING. CANCELLED and FAILED rows are history: a participant who cancelled
 * may register again, and any number of history rows may exist.
 *
 * The rule must be enforced by the DATABASE, so it holds even for code that bypasses the DAO and
 * for concurrent inserts that both "checked first".
 */
public final class RegistrationSchema {

    private RegistrationSchema() {
    }

    public static void create(Connection c) throws SQLException {
        try (Statement s = c.createStatement()) {
            s.execute("DROP TABLE IF EXISTS cu_registrations");
            s.execute("""
                    CREATE TABLE cu_registrations (
                        id          BIGSERIAL PRIMARY KEY,
                        event_id    BIGINT NOT NULL,
                        participant TEXT   NOT NULL,
                        status      TEXT   NOT NULL
                                    CHECK (status IN ('CONFIRMED', 'PENDING', 'CANCELLED', 'FAILED'))
                    )""");
            // TODO: add the index that enforces "one ACTIVE registration per (event_id, participant)".
            //       Hint: a plain UNIQUE (event_id, participant) is wrong - it would forbid re-registering
            //       after a cancellation. Think "CREATE UNIQUE INDEX ... WHERE ...".
        }
    }
}
