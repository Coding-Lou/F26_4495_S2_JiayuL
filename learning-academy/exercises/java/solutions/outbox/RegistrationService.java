package outbox;

import outbox.OutboxSupport.Db;
import outbox.OutboxSupport.FaultHook;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.util.UUID;

/** Reference solution for ex.transactional-outbox, part 1 (simplified teaching code). */
public final class RegistrationService {

    private final Db db;
    private final FaultHook hook;

    public RegistrationService(Db db, FaultHook hook) {
        this.db = db;
        this.hook = hook;
    }

    public UUID confirm(long eventId, String participant) throws SQLException {
        UUID registrationId = UUID.randomUUID();
        try (Connection c = db.open()) {
            c.setAutoCommit(false);
            try {
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO ob_registrations (id, event_id, participant, status) VALUES (?, ?, ?, 'CONFIRMED')")) {
                    ps.setObject(1, registrationId);
                    ps.setLong(2, eventId);
                    ps.setString(3, participant);
                    ps.executeUpdate();
                }
                hook.afterStateChange();
                insertEvent(c, registrationId, "RegistrationConfirmed", 1,
                        payload(registrationId, eventId, participant, "CONFIRMED"));
                c.commit();
                return registrationId;
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
    }

    public boolean cancel(UUID registrationId) throws SQLException {
        try (Connection c = db.open()) {
            c.setAutoCommit(false);
            try {
                int changed;
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE ob_registrations SET status = 'CANCELLED' WHERE id = ? AND status = 'CONFIRMED'")) {
                    ps.setObject(1, registrationId);
                    changed = ps.executeUpdate();
                }
                if (changed == 0) {
                    c.rollback();
                    return false;                          // not a real transition: no event
                }
                hook.afterStateChange();
                insertEvent(c, registrationId, "RegistrationCancelled", 2,
                        "{\"registrationId\":\"" + registrationId + "\",\"status\":\"CANCELLED\"}");
                c.commit();
                return true;
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
    }

    private static void insertEvent(Connection c, UUID aggregateId, String type, long version, String payload)
            throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("""
                INSERT INTO ob_outbox (id, aggregate_type, aggregate_id, type, payload, aggregate_version)
                VALUES (?, 'Registration', ?, ?, ?, ?)""")) {
            ps.setObject(1, UUID.randomUUID());
            ps.setString(2, aggregateId.toString());
            ps.setString(3, type);
            ps.setString(4, payload);
            ps.setLong(5, version);
            ps.executeUpdate();
        }
    }

    private static String payload(UUID id, long eventId, String participant, String status) {
        // Teaching shortcut: real code would use a JSON library and escape the values.
        return "{\"registrationId\":\"" + id + "\",\"eventId\":" + eventId
                + ",\"participant\":\"" + participant + "\",\"status\":\"" + status + "\"}";
    }
}
