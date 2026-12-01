-- Read-cache support for group events (multi-layer cache, see docs/MULTI_LAYER_CACHE_DESIGN.md).
--
-- 1. group_events.revision: a monotonic revision of the CACHEABLE metadata of an event. It is kept
--    by a trigger, not by application code, so every write path is covered: JPA, the native
--    UPDATE statements in GroupEventRepository, the demo seed and manual SQL.
--      * It advances by exactly one when any metadata column changes: organizer, trail, title,
--        description, capacity, starts_at, ends_at, status, the registration window.
--      * It does NOT advance when only seats_taken or updated_at change (every registration and
--        every cancellation of a registration changes seats_taken). The seat count is cached
--        separately and briefly, never under this revision.
--      * It cannot be set by a statement: the trigger overwrites any value written to it.
--
-- 2. cache_invalidation_outbox: a transactional outbox. The AFTER trigger inserts one row in the
--    SAME transaction as the change that advanced the revision, so a committed change always has
--    a committed invalidation intent, even if the application dies right after the commit. A
--    relay publishes the rows to Redis (at least once; the Redis fence makes duplicates and
--    reordering harmless) and then sets published_at.

ALTER TABLE group_events
    ADD COLUMN revision BIGINT NOT NULL DEFAULT 1;

CREATE TABLE cache_invalidation_outbox (
    id            BIGSERIAL PRIMARY KEY,
    resource_type VARCHAR(32) NOT NULL,
    resource_id   UUID        NOT NULL,
    revision      BIGINT      NOT NULL,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT clock_timestamp(),
    published_at  TIMESTAMP WITH TIME ZONE
);

-- The relay scans only unpublished rows; the cleanup scans only published ones.
CREATE INDEX idx_cache_outbox_unpublished ON cache_invalidation_outbox (id) WHERE published_at IS NULL;
CREATE INDEX idx_cache_outbox_published   ON cache_invalidation_outbox (published_at) WHERE published_at IS NOT NULL;

CREATE FUNCTION group_events_revision() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF (NEW.organizer_subject, NEW.trail_id, NEW.title, NEW.description, NEW.capacity,
            NEW.starts_at, NEW.ends_at, NEW.status,
            NEW.registration_opens_at, NEW.registration_closes_at, NEW.created_at)
           IS DISTINCT FROM
           (OLD.organizer_subject, OLD.trail_id, OLD.title, OLD.description, OLD.capacity,
            OLD.starts_at, OLD.ends_at, OLD.status,
            OLD.registration_opens_at, OLD.registration_closes_at, OLD.created_at) THEN
            NEW.revision := OLD.revision + 1;
        ELSE
            NEW.revision := OLD.revision;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION group_events_cache_outbox() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.revision <> OLD.revision THEN
        INSERT INTO cache_invalidation_outbox (resource_type, resource_id, revision)
        VALUES ('event', NEW.id, NEW.revision);
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_group_events_revision
    BEFORE UPDATE ON group_events
    FOR EACH ROW EXECUTE FUNCTION group_events_revision();

CREATE TRIGGER trg_group_events_cache_outbox
    AFTER INSERT OR UPDATE ON group_events
    FOR EACH ROW EXECUTE FUNCTION group_events_cache_outbox();
