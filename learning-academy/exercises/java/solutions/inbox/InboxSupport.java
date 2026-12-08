package inbox;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;

/** GIVEN: schema, types and hooks for ex.transactional-inbox. */
public final class InboxSupport {

    private InboxSupport() {
    }

    @FunctionalInterface
    public interface Db {
        Connection open() throws SQLException;
    }

    /** A registration domain event as delivered (possibly more than once, possibly out of order). */
    public record RegistrationEvent(UUID eventId, UUID registrationId, String status, long version) {
    }

    public enum HandleResult {
        /** First time this event id was seen; projection advanced and an intent was written. */
        APPLIED,
        /** This consumer already processed this event id: nothing changed. */
        DUPLICATE,
        /** First time seen, but older than the projection: recorded in the inbox, nothing else changed. */
        STALE
    }

    /** Called after all statements and before COMMIT, so tests can inject a crash there. */
    @FunctionalInterface
    public interface FaultHook {
        FaultHook NONE = () -> { };

        void beforeCommit();
    }

    public static void createSchema(Connection c) throws SQLException {
        try (Statement s = c.createStatement()) {
            s.execute("DROP TABLE IF EXISTS ib_inbox, ib_projection, ib_intents");
            s.execute("""
                    CREATE TABLE ib_inbox (
                        consumer    TEXT        NOT NULL,
                        event_id    UUID        NOT NULL,
                        received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                        PRIMARY KEY (consumer, event_id)
                    )""");
            s.execute("""
                    CREATE TABLE ib_projection (
                        registration_id UUID   PRIMARY KEY,
                        status          TEXT   NOT NULL,
                        version         BIGINT NOT NULL
                    )""");
            s.execute("""
                    CREATE TABLE ib_intents (
                        id              BIGSERIAL PRIMARY KEY,
                        source_event_id UUID NOT NULL UNIQUE,
                        kind            TEXT NOT NULL
                    )""");
        }
    }
}
