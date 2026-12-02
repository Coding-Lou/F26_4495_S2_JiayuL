-- Domain outbox for registration lifecycle events (RegistrationConfirmed, RegistrationCancelled).
--
-- A row is inserted in the SAME transaction as the registration state transition it describes, so a
-- committed transition always has its event and a rolled-back one never does. Nothing here talks to
-- Kafka: Debezium reads the committed row from the WAL and its Outbox Event Router publishes it.
-- This table is separate from cache_invalidation_outbox (V4), which serves the read cache.
--
-- Column names id, aggregatetype, aggregateid, type and payload are the defaults of the Debezium
-- Outbox Event Router. payload holds the complete event envelope (schema version 1), see
-- docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md section 4.5.
CREATE TABLE registration_domain_outbox (
    id                 UUID PRIMARY KEY,                  -- the stable logical event id
    aggregatetype      TEXT        NOT NULL,              -- 'Registration' (routes to topic events.Registration)
    aggregateid        TEXT        NOT NULL,              -- the registration id (Kafka message key)
    type               TEXT        NOT NULL,              -- event type
    payload            JSONB       NOT NULL,              -- the full envelope
    aggregate_version  BIGINT      NOT NULL,              -- CONFIRMED = 1, CANCELLED = 2
    schema_version     INTEGER     NOT NULL,
    occurred_at        TIMESTAMPTZ NOT NULL,
    correlation_id     TEXT,
    causation_id       TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- One logical event per aggregate state transition: a redelivered work item or a retried
    -- transaction can never add a second event for the same transition.
    CONSTRAINT uq_registration_domain_outbox_transition
        UNIQUE (aggregatetype, aggregateid, aggregate_version)
);

-- Retention cleanup and the "oldest retained event" gauge.
CREATE INDEX idx_registration_domain_outbox_created_at ON registration_domain_outbox (created_at);

-- Change data capture of group_events (pipeline A): with the default replica identity an UPDATE
-- record carries no old row, so a consumer could not tell a metadata change (revision moved) from
-- an irrelevant one (seats_taken). FULL puts the old row in the WAL record. The cost is a larger
-- WAL record for every update of group_events; it is measured in experiment E18.
ALTER TABLE group_events REPLICA IDENTITY FULL;
