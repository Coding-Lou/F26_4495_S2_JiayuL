package outbox;

import outbox.OutboxSupport.Db;
import outbox.OutboxSupport.OutboxMessage;
import outbox.OutboxSupport.Publisher;

import java.sql.SQLException;

/**
 * Exercise ex.transactional-outbox, part 2: a simple POLLING relay (teaching version).
 *
 * The real project does not poll: Debezium reads committed outbox rows from the PostgreSQL WAL and its
 * Outbox Event Router publishes them to Kafka. A polling relay has the same delivery guarantee, which is
 * what this part teaches: AT-LEAST-ONCE.
 *
 * publishPending(limit):
 *  - select unpublished rows (published_at IS NULL) ordered by seq, at most limit;
 *  - for each: publisher.publish(message) FIRST, then mark it published (published_at = now());
 *  - if publish throws, stop the batch (do not skip ahead: that would reorder events) and return the
 *    number published so far. The failed row stays unpublished and is retried by the next call.
 */
public final class OutboxRelay {

    private final Db db;
    private final Publisher publisher;

    public OutboxRelay(Db db, Publisher publisher) {
        this.db = db;
        this.publisher = publisher;
    }

    public int publishPending(int limit) throws SQLException {
        // TODO 5: implement the loop described above. Why is "mark first, then publish" wrong?
        throw new UnsupportedOperationException("TODO: implement publishPending");
    }
}
