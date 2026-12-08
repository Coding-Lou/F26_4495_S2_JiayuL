package inbox;

import inbox.InboxSupport.Db;
import inbox.InboxSupport.FaultHook;
import inbox.InboxSupport.HandleResult;
import inbox.InboxSupport.RegistrationEvent;

import java.sql.SQLException;

/**
 * Exercise ex.transactional-inbox: an idempotent, order-tolerant consumer.
 *
 * In ONE transaction:
 *  1. INSERT INTO ib_inbox (consumer, event_id) ... ON CONFLICT DO NOTHING
 *     0 rows inserted -> this event id was already processed -> DUPLICATE (nothing else runs).
 *  2. Upsert ib_projection, but only when the incoming version is NEWER than the stored one
 *     (INSERT ... ON CONFLICT (registration_id) DO UPDATE SET ... WHERE ib_projection.version < EXCLUDED.version).
 *     0 rows -> STALE: commit (keep the inbox row) and write no intent.
 *  3. INSERT INTO ib_intents (source_event_id, kind) VALUES (event id, 'NOTIFY_' + status).
 *  4. hook.beforeCommit(); then COMMIT -> APPLIED.
 * Any exception: ROLLBACK (so the inbox row disappears too and a redelivery is processed again) and rethrow.
 *
 * Do not keep a Set of seen ids in memory: it is lost on restart and not shared between instances.
 * The PRIMARY KEY of ib_inbox is the guarantee.
 */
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
        // TODO: implement steps 1-4 with setAutoCommit(false), commit and rollback.
        throw new UnsupportedOperationException("TODO: implement handle");
    }
}
