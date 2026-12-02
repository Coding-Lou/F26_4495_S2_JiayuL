package com.jay.outdoor.activity.events;

import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.json.JsonMapper;

import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;

/**
 * Records a registration lifecycle fact in the domain outbox. Called by the two write paths INSIDE
 * their transaction, only at the moment the transition really happened:
 * <ul>
 *   <li>{@link #recordConfirmed}: the seat was reserved and the registration is CONFIRMED (version 1);</li>
 *   <li>{@link #recordCancelled}: a CONFIRMED registration was cancelled and its seat released (version 2).</li>
 * </ul>
 * It is never called for a compensation, a failure record, a rollback branch, a duplicate or a
 * participant that is no longer admitted. With {@code activity.events.domain-outbox.enabled=false}
 * every method returns immediately and nothing else changes.
 *
 * <p>The event id is a random UUID created here, at the transition; it is stored once, and the unique
 * constraint on the aggregate version keeps a retried or redelivered transition from adding a second
 * logical event. The correlation id is the MDC key {@code correlationId} when present, else a new
 * UUID; the causation id is not used yet.
 */
@Component
public class DomainOutboxRecorder {

    public static final String CORRELATION_MDC_KEY = "correlationId";

    private final DomainOutboxProperties properties;
    private final DomainOutboxWriter writer;
    private final DomainOutboxMetrics metrics;
    private final Clock clock;
    private final JsonMapper mapper = JsonMapper.builder().build();

    @Autowired
    public DomainOutboxRecorder(DomainOutboxProperties properties, DomainOutboxWriter writer,
                                DomainOutboxMetrics metrics, Clock clock) {
        this.properties = properties;
        this.writer = writer;
        this.metrics = metrics;
        this.clock = clock;
    }

    /** A recorder that never writes, for code that builds services by hand (and tests of the unchanged behaviour). */
    public static DomainOutboxRecorder disabled() {
        return new DomainOutboxRecorder(DomainOutboxProperties.disabled(), null, null, Clock.systemUTC());
    }

    public boolean isEnabled() {
        return properties.enabled();
    }

    public void recordConfirmed(UUID registrationId, UUID groupEventId, String participantSubject) {
        record(RegistrationEventType.CONFIRMED, registrationId, groupEventId, participantSubject);
    }

    public void recordCancelled(UUID registrationId, UUID groupEventId, String participantSubject) {
        record(RegistrationEventType.CANCELLED, registrationId, groupEventId, participantSubject);
    }

    private void record(RegistrationEventType type, UUID registrationId, UUID groupEventId, String participantSubject) {
        if (!properties.enabled()) {
            return;
        }
        Objects.requireNonNull(registrationId, "registrationId");
        Objects.requireNonNull(groupEventId, "groupEventId");
        Objects.requireNonNull(participantSubject, "participantSubject");

        // PostgreSQL keeps microseconds: truncating here keeps the payload and the column identical.
        Instant occurredAt = clock.instant().truncatedTo(ChronoUnit.MICROS);
        String correlationId = MDC.get(CORRELATION_MDC_KEY);
        if (correlationId == null || correlationId.isBlank()) {
            correlationId = UUID.randomUUID().toString();
        }
        RegistrationEventEnvelope envelope = new RegistrationEventEnvelope(
                UUID.randomUUID(), type.eventType(), RegistrationEventEnvelope.AGGREGATE_TYPE,
                registrationId.toString(), type.aggregateVersion(), occurredAt,
                RegistrationEventEnvelope.SCHEMA_VERSION, correlationId, null,
                new RegistrationEventEnvelope.Payload(registrationId, groupEventId, participantSubject, type.status()));
        String json = mapper.writeValueAsString(envelope);
        try {
            writer.insert(envelope, json);
        } catch (RuntimeException e) {
            metrics.insertFailed();
            throw e;
        }
        countWhenCommitted(type);
    }

    /** The committed counter must not move for a transaction that rolls back. */
    private void countWhenCommitted(RegistrationEventType type) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    metrics.committed(type);
                }
            });
        } else {
            metrics.committed(type);
        }
    }
}
