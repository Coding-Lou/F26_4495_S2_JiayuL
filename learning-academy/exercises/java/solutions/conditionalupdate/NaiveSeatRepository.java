package conditionalupdate;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;

/**
 * GIVEN (do not fix): the read-then-update anti-pattern, kept so the tests can show its bug.
 *
 * The decision ("is there a seat?") is made in Java on a value read earlier. Between the SELECT and
 * the UPDATE another transaction can change the row, and the UPDATE then writes a value computed
 * from stale data (a lost update).
 */
public final class NaiveSeatRepository {

    public int readSeatsTaken(Connection c, long eventId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT seats_taken FROM cu_events WHERE id = ?")) {
            ps.setLong(1, eventId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) {
                    throw new IllegalStateException("no event " + eventId);
                }
                return rs.getInt(1);
            }
        }
    }

    public void writeSeatsTaken(Connection c, long eventId, int value) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("UPDATE cu_events SET seats_taken = ? WHERE id = ?")) {
            ps.setInt(1, value);
            ps.setLong(2, eventId);
            ps.executeUpdate();
        }
    }
}
