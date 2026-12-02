package com.jay.outdoor.activity.events;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.sql.Timestamp;

/**
 * Inserts one row of {@code registration_domain_outbox}. It uses the JDBC connection of the AMBIENT
 * transaction (the JPA transaction manager exposes its connection to {@link JdbcTemplate}), so the
 * row commits or rolls back together with the registration transition that caused it. Without an
 * active transaction it refuses to write: an outbox row outside the transition's transaction would
 * defeat the purpose.
 *
 * <p>A unique violation on {@code (aggregatetype, aggregateid, aggregate_version)} is NOT swallowed:
 * the same logical transition was already recorded, which the callers' own guards make impossible
 * (a redelivered work item returns before the transaction when an active registration exists, and a
 * cancellation needs a CONFIRMED row), so a violation means a bug and fails the whole transition.
 */
@Component
public class DomainOutboxWriter {

    private static final String INSERT = """
            INSERT INTO registration_domain_outbox
                (id, aggregatetype, aggregateid, type, payload, aggregate_version, schema_version,
                 occurred_at, correlation_id, causation_id)
            VALUES (?, ?, ?, ?, CAST(? AS jsonb), ?, ?, ?, ?, ?)""";

    private final JdbcTemplate jdbc;

    public DomainOutboxWriter(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** @param payloadJson the serialized envelope, stored as the {@code payload} column */
    public void insert(RegistrationEventEnvelope envelope, String payloadJson) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("The domain outbox must be written inside the transaction of the transition");
        }
        jdbc.update(INSERT, ps -> {
            ps.setObject(1, envelope.eventId());
            ps.setString(2, envelope.aggregateType());
            ps.setString(3, envelope.aggregateId());
            ps.setString(4, envelope.eventType());
            ps.setString(5, payloadJson);
            ps.setLong(6, envelope.aggregateVersion());
            ps.setInt(7, envelope.schemaVersion());
            ps.setTimestamp(8, Timestamp.from(envelope.occurredAt()));
            ps.setString(9, envelope.correlationId());
            ps.setString(10, envelope.causationId());
        });
    }
}
