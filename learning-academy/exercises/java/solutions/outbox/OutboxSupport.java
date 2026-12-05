package outbox;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;

/** GIVEN: schema, small types and hooks for ex.transactional-outbox. */
public final class OutboxSupport {

    private OutboxSupport() {
    }

    /** Opens a new JDBC connection (auto-commit on). */
    @FunctionalInterface
    public interface Db {
        Connection open() throws SQLException;
    }

    /** A row of the outbox as the relay sees it. id is the stable logical event id. */
    public record OutboxMessage(UUID id, String aggregateId, String type, long aggregateVersion, String payload) {
    }

    /** Stands in for a Kafka producer. Throwing means "not confirmed by the broker". */
    @FunctionalInterface
    public interface Publisher {
        void publish(OutboxMessage message);
    }

    /** Called between the state change and the outbox insert, so tests can inject a crash there. */
    @FunctionalInterface
    public interface FaultHook {
        FaultHook NONE = () -> { };

        void afterStateChange();
    }

    public static void createSchema(Connection c) throws SQLException {
        try (Statement s = c.createStatement()) {
            s.execute("DROP TABLE IF EXISTS ob_outbox");
            s.execute("DROP TABLE IF EXISTS ob_registrations");
            s.execute("""
                    CREATE TABLE ob_registrations (
                        id          UUID PRIMARY KEY,
                        event_id    BIGINT NOT NULL,
                        participant TEXT   NOT NULL,
                        status      TEXT   NOT NULL
                    )""");
            s.execute("""
                    CREATE TABLE ob_outbox (
                        id                UUID PRIMARY KEY,
                        seq               BIGSERIAL UNIQUE,
                        aggregate_type    TEXT        NOT NULL,
                        aggregate_id      TEXT        NOT NULL,
                        type              TEXT        NOT NULL,
                        payload           TEXT        NOT NULL,
                        aggregate_version BIGINT      NOT NULL,
                        created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
                        published_at      TIMESTAMPTZ,
                        CONSTRAINT uq_ob_outbox_transition UNIQUE (aggregate_type, aggregate_id, aggregate_version)
                    )""");
        }
    }
}
