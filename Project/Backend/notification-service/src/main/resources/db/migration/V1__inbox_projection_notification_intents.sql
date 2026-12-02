-- Downstream persistence of the registration domain events (design document section 4.6).

-- Idempotency boundary: one row per (consumer, event). The PRIMARY KEY is the final correctness
-- guarantee against duplicate delivery; no lock, cache or in-memory set is relied on.
CREATE TABLE inbox_events (
    consumer     text        NOT NULL,
    event_id     uuid        NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now(),
    processed_at timestamptz,
    PRIMARY KEY (consumer, event_id)
);

-- Supports the bounded retention cleanup (oldest rows first).
CREATE INDEX idx_inbox_events_received_at ON inbox_events (received_at);

-- Current state of every registration as last told by the events. Updated only by a strictly newer
-- aggregate_version, so a late or replayed older event never overwrites newer state.
CREATE TABLE registration_projection (
    registration_id   uuid PRIMARY KEY,
    group_event_id    uuid        NOT NULL,
    participant_ref   text        NOT NULL,
    status            text        NOT NULL,
    aggregate_version bigint      NOT NULL,
    updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_registration_projection_group_event ON registration_projection (group_event_id);

-- A persisted notification INTENT. Nothing is ever sent to anybody; the row is the observable
-- downstream business effect. source_event_id UNIQUE makes the intent idempotent per event.
CREATE TABLE notification_intents (
    id              uuid PRIMARY KEY,
    source_event_id uuid        NOT NULL UNIQUE,
    intent_type     text        NOT NULL,
    recipient_ref   text        NOT NULL,
    group_event_id  uuid        NOT NULL,
    status          text        NOT NULL DEFAULT 'PENDING',
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_notification_intents_group_event ON notification_intents (group_event_id);

-- Observable downstream statistics: participation per group event, derived from the projection.
CREATE VIEW group_event_participation AS
SELECT group_event_id,
       count(*) FILTER (WHERE status = 'CONFIRMED') AS confirmed_count,
       count(*) FILTER (WHERE status = 'CANCELLED') AS cancelled_count,
       count(*)                                     AS registration_count,
       max(updated_at)                              AS last_updated_at
FROM registration_projection
GROUP BY group_event_id;
