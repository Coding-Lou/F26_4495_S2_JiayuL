package conditionalupdate;

import java.sql.Connection;
import java.sql.SQLException;

/**
 * Exercise ex.pg-conditional-update.
 *
 * Table (created by the tests):
 *   cu_events(id BIGINT PRIMARY KEY, capacity INT NOT NULL, seats_taken INT NOT NULL, status TEXT NOT NULL)
 *
 * Rules:
 *  - Each method is exactly ONE SQL statement. No SELECT before the UPDATE.
 *  - The WHERE clause carries every business rule, so the database decides atomically.
 *  - Use the Connection you are given; never change its auto-commit mode or commit it yourself
 *    (the caller owns the transaction).
 */
public final class SeatRepository {

    /**
     * Takes one seat if the event exists, is OPEN and has seats_taken < capacity.
     *
     * @return true when exactly one row was updated
     */
    public boolean tryReserveSeat(Connection c, long eventId) throws SQLException {
        // TODO 1: UPDATE cu_events SET seats_taken = seats_taken + 1 WHERE id = ? AND <rules>
        // TODO 2: return executeUpdate() == 1
        throw new UnsupportedOperationException("TODO: implement tryReserveSeat as one conditional UPDATE");
    }

    /**
     * Gives one seat back; never drives seats_taken below zero.
     *
     * @return true when exactly one row was updated
     */
    public boolean tryReleaseSeat(Connection c, long eventId) throws SQLException {
        // TODO 3: the mirror image, guarded by seats_taken > 0
        throw new UnsupportedOperationException("TODO: implement tryReleaseSeat as one conditional UPDATE");
    }
}
