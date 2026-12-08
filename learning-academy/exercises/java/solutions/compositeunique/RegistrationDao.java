package compositeunique;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;

/** Reference solution for ex.composite-unique, part 2 (simplified teaching code). */
public final class RegistrationDao {

    static final String UNIQUE_VIOLATION = "23505";

    public RegisterResult register(Connection c, long eventId, String participant) throws SQLException {
        String sql = "INSERT INTO cu_registrations (event_id, participant, status) VALUES (?, ?, 'CONFIRMED')";
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, eventId);
            ps.setString(2, participant);
            ps.executeUpdate();
            return RegisterResult.CREATED;
        } catch (SQLException e) {
            if (UNIQUE_VIOLATION.equals(e.getSQLState())) {
                return RegisterResult.DUPLICATE;
            }
            throw e;
        }
    }

    public boolean cancel(Connection c, long eventId, String participant) throws SQLException {
        String sql = """
                UPDATE cu_registrations
                   SET status = 'CANCELLED'
                 WHERE event_id = ? AND participant = ? AND status = 'CONFIRMED'
                """;
        try (PreparedStatement ps = c.prepareStatement(sql)) {
            ps.setLong(1, eventId);
            ps.setString(2, participant);
            return ps.executeUpdate() == 1;
        }
    }
}
