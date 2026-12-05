package conditionalupdate;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;

/** Reference solution for ex.pg-conditional-update (simplified teaching code). */
public final class SeatRepository {

    private static final String RESERVE = """
            UPDATE cu_events
               SET seats_taken = seats_taken + 1
             WHERE id = ?
               AND status = 'OPEN'
               AND seats_taken < capacity
            """;

    private static final String RELEASE = """
            UPDATE cu_events
               SET seats_taken = seats_taken - 1
             WHERE id = ?
               AND seats_taken > 0
            """;

    public boolean tryReserveSeat(Connection c, long eventId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(RESERVE)) {
            ps.setLong(1, eventId);
            return ps.executeUpdate() == 1;
        }
    }

    public boolean tryReleaseSeat(Connection c, long eventId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(RELEASE)) {
            ps.setLong(1, eventId);
            return ps.executeUpdate() == 1;
        }
    }
}
