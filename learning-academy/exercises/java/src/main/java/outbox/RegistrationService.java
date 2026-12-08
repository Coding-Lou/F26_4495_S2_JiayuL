package outbox;

import outbox.OutboxSupport.Db;
import outbox.OutboxSupport.FaultHook;

import java.sql.Connection;
import java.sql.SQLException;
import java.util.UUID;

/**
 * Exercise ex.transactional-outbox, part 1: write the state change and its event in ONE transaction.
 *
 * Never publish to a broker from here. The outbox row IS the event; a relay (part 2, or Debezium in the
 * real project) delivers it after the commit. This removes the dual-write problem: either both rows
 * commit or neither does.
 *
 * Outbox row contents: aggregate_type 'Registration', aggregate_id = registration id,
 * type 'RegistrationConfirmed' (version 1) or 'RegistrationCancelled' (version 2), payload = a small JSON
 * string such as {"registrationId":"...","eventId":42,"participant":"alice","status":"CONFIRMED"}.
 */
public final class RegistrationService {

    private final Db db;
    private final FaultHook hook;

    public RegistrationService(Db db, FaultHook hook) {
        this.db = db;
        this.hook = hook;
    }

    /** Inserts a CONFIRMED registration and its RegistrationConfirmed event atomically. */
    public UUID confirm(long eventId, String participant) throws SQLException {
        // TODO 1: open a connection, setAutoCommit(false)
        // TODO 2: INSERT INTO ob_registrations ...; then hook.afterStateChange(); then INSERT INTO ob_outbox ...
        // TODO 3: commit; on ANY exception rollback and rethrow; always close the connection
        throw new UnsupportedOperationException("TODO: implement confirm");
    }

    /**
     * Cancels a CONFIRMED registration and writes RegistrationCancelled (version 2) in the same transaction.
     * Returns false, writing nothing, if the registration is not currently CONFIRMED.
     */
    public boolean cancel(UUID registrationId) throws SQLException {
        // TODO 4: conditional UPDATE ... WHERE id = ? AND status = 'CONFIRMED'; only when it changed 1 row,
        //         hook.afterStateChange() and insert the outbox row; commit / rollback as above
        throw new UnsupportedOperationException("TODO: implement cancel");
    }
}
