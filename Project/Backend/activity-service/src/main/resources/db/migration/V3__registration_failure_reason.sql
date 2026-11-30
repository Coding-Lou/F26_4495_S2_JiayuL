-- Terminal failure model for queued registrations.
--
-- A registration that was admitted in Redis but permanently rejected at fulfillment (event
-- cancelled, closed, not yet open, full, or retries exhausted) is recorded as a FAILED row with a
-- machine-readable reason. The reason is never an exception message.
ALTER TABLE event_registrations
    ADD COLUMN failure_reason VARCHAR(32);

ALTER TABLE event_registrations
    ADD CONSTRAINT chk_event_registrations_failure_reason
        CHECK (failure_reason IS NULL OR status = 'FAILED');

-- Latest registration row of one participant for one event (status endpoint, FAILED lookup).
-- The unique index from V2 is partial (active statuses only) and cannot serve this query.
CREATE INDEX idx_event_registrations_event_participant_created_at
    ON event_registrations (event_id, participant_subject, created_at DESC);
