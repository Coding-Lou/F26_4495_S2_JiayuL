package compositeunique;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;

/** Reference solution for ex.composite-unique, part 1 (simplified teaching code). */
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
            // Partial unique index: uniqueness applies only to rows that match the WHERE clause.
            s.execute("""
                    CREATE UNIQUE INDEX uq_cu_registrations_active
                        ON cu_registrations (event_id, participant)
                     WHERE status IN ('CONFIRMED', 'PENDING')""");
        }
    }
}
