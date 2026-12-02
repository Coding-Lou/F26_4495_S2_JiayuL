package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.event.EventEnvelope;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * The isolated unsafe baseline of the duplicate-delivery comparison. It writes notification intents
 * with a fresh random id into a separate table that has NO uniqueness on the source event, so a
 * redelivered event visibly creates a second effect. The table is created by this code only (never by
 * Flyway) and is never read by anything but the lab state endpoint.
 */
@Repository
public class UnsafeLabRepository {

    static final String TABLE = "notification_intents_unsafe_lab";

    private final JdbcTemplate jdbc;
    private final AtomicBoolean created = new AtomicBoolean();

    public UnsafeLabRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public void ensureTable() {
        if (created.get()) {
            return;
        }
        jdbc.execute("CREATE TABLE IF NOT EXISTS " + TABLE + " ("
                + "id uuid PRIMARY KEY, "
                + "source_event_id uuid NOT NULL, "
                + "intent_type text NOT NULL, "
                + "recipient_ref text NOT NULL, "
                + "group_event_id uuid NOT NULL, "
                + "created_at timestamptz NOT NULL DEFAULT now())");
        created.set(true);
    }

    /** Plain insert, no ON CONFLICT: duplicates are written on purpose. */
    public int insert(EventEnvelope event, String intentType) {
        return jdbc.update("INSERT INTO " + TABLE
                        + " (id, source_event_id, intent_type, recipient_ref, group_event_id) VALUES (?, ?, ?, ?, ?)",
                UUID.randomUUID(), event.eventId(), intentType, event.payload().participantRef(),
                event.payload().groupEventId());
    }

    public long count() {
        Boolean exists = jdbc.queryForObject("SELECT to_regclass(?) IS NOT NULL", Boolean.class, TABLE);
        if (!Boolean.TRUE.equals(exists)) {
            return 0;
        }
        Long rows = jdbc.queryForObject("SELECT count(*) FROM " + TABLE, Long.class);
        return rows == null ? 0 : rows;
    }

    /** Test and lab reset support. */
    public void truncate() {
        ensureTable();
        jdbc.execute("TRUNCATE TABLE " + TABLE);
    }
}
