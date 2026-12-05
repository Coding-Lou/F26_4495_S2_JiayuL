package compositeunique;

import java.sql.Connection;
import java.sql.SQLException;

/**
 * Exercise ex.composite-unique, part 2: the DAO.
 *
 * Do NOT "SELECT first, then INSERT if absent": two concurrent callers would both see nothing.
 * Insert directly and translate the database's unique violation into a business result.
 * The connection is in auto-commit mode (see the common bugs for why that matters).
 */
public final class RegistrationDao {

    /** PostgreSQL SQLSTATE for unique_violation. */
    static final String UNIQUE_VIOLATION = "23505";

    /** Inserts a CONFIRMED registration; DUPLICATE when the participant already has an active one. */
    public RegisterResult register(Connection c, long eventId, String participant) throws SQLException {
        // TODO 1: INSERT INTO cu_registrations (event_id, participant, status) VALUES (?, ?, 'CONFIRMED')
        // TODO 2: catch SQLException; if UNIQUE_VIOLATION.equals(e.getSQLState()) return DUPLICATE; else rethrow
        throw new UnsupportedOperationException("TODO: implement register");
    }

    /** Moves the active CONFIRMED registration to CANCELLED. Returns false if there was none. */
    public boolean cancel(Connection c, long eventId, String participant) throws SQLException {
        // TODO 3: one conditional UPDATE ... WHERE event_id = ? AND participant = ? AND status = 'CONFIRMED'
        throw new UnsupportedOperationException("TODO: implement cancel");
    }
}
