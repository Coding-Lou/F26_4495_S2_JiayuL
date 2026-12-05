package outbox;

import outbox.OutboxSupport.Db;
import outbox.OutboxSupport.OutboxMessage;
import outbox.OutboxSupport.Publisher;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** Reference solution for ex.transactional-outbox, part 2 (simplified teaching code). */
public final class OutboxRelay {

    private final Db db;
    private final Publisher publisher;

    public OutboxRelay(Db db, Publisher publisher) {
        this.db = db;
        this.publisher = publisher;
    }

    public int publishPending(int limit) throws SQLException {
        try (Connection c = db.open()) {
            List<OutboxMessage> batch = new ArrayList<>();
            try (PreparedStatement ps = c.prepareStatement("""
                    SELECT id, aggregate_id, type, aggregate_version, payload
                      FROM ob_outbox
                     WHERE published_at IS NULL
                     ORDER BY seq
                     LIMIT ?""")) {
                ps.setInt(1, limit);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        batch.add(new OutboxMessage(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3),
                                rs.getLong(4), rs.getString(5)));
                    }
                }
            }
            int published = 0;
            for (OutboxMessage m : batch) {
                try {
                    publisher.publish(m);                 // 1. publish first...
                } catch (RuntimeException notConfirmed) {
                    break;                                // keep order: retry this row next time
                }
                try (PreparedStatement mark = c.prepareStatement(
                        "UPDATE ob_outbox SET published_at = now() WHERE id = ?")) {
                    mark.setObject(1, m.id());            // 2. ...then mark. A crash in between = republish.
                    mark.executeUpdate();
                }
                published++;
            }
            return published;
        }
    }
}
