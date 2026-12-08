package inbox;

import inbox.InboxSupport.Db;
import inbox.InboxSupport.FaultHook;
import inbox.InboxSupport.HandleResult;
import inbox.InboxSupport.RegistrationEvent;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;

/** Reference solution for ex.transactional-inbox (simplified teaching code). */
public final class InboxProcessor {

    private final Db db;
    private final String consumer;
    private final FaultHook hook;

    public InboxProcessor(Db db, String consumer, FaultHook hook) {
        this.db = db;
        this.consumer = consumer;
        this.hook = hook;
    }

    public HandleResult handle(RegistrationEvent event) throws SQLException {
        try (Connection c = db.open()) {
            c.setAutoCommit(false);
            try {
                // 1. Claim the event id. A concurrent duplicate blocks here until the first commits, then gets 0.
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO ib_inbox (consumer, event_id) VALUES (?, ?) ON CONFLICT DO NOTHING")) {
                    ps.setString(1, consumer);
                    ps.setObject(2, event.eventId());
                    if (ps.executeUpdate() == 0) {
                        c.rollback();
                        return HandleResult.DUPLICATE;
                    }
                }
                // 2. Advance the projection only with a strictly newer version.
                int advanced;
                try (PreparedStatement ps = c.prepareStatement("""
                        INSERT INTO ib_projection (registration_id, status, version) VALUES (?, ?, ?)
                        ON CONFLICT (registration_id) DO UPDATE
                           SET status = EXCLUDED.status, version = EXCLUDED.version
                         WHERE ib_projection.version < EXCLUDED.version""")) {
                    ps.setObject(1, event.registrationId());
                    ps.setString(2, event.status());
                    ps.setLong(3, event.version());
                    advanced = ps.executeUpdate();
                }
                if (advanced == 0) {
                    hook.beforeCommit();
                    c.commit();                       // keep the inbox row: this event is consumed
                    return HandleResult.STALE;
                }
                // 3. The business effect, idempotent per source event as a second line of defence.
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO ib_intents (source_event_id, kind) VALUES (?, ?)")) {
                    ps.setObject(1, event.eventId());
                    ps.setString(2, "NOTIFY_" + event.status());
                    ps.executeUpdate();
                }
                hook.beforeCommit();
                c.commit();
                return HandleResult.APPLIED;
            } catch (SQLException | RuntimeException e) {
                c.rollback();
                throw e;
            }
        }
    }
}
