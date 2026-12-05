package streamconsumer;

import io.lettuce.core.Consumer;
import io.lettuce.core.Limit;
import io.lettuce.core.Range;
import io.lettuce.core.RedisBusyException;
import io.lettuce.core.StreamMessage;
import io.lettuce.core.XGroupCreateArgs;
import io.lettuce.core.XReadArgs;
import io.lettuce.core.api.sync.RedisCommands;
import io.lettuce.core.models.stream.PendingMessage;

import java.time.Duration;
import java.util.List;

/**
 * Exercise ex.stream-consumer: a minimal Redis Streams consumer-group worker.
 *
 * Semantics to implement (at-least-once):
 *  - an entry is acknowledged (XACK) only AFTER the handler returned normally;
 *  - a handler exception leaves the entry in the group's Pending Entries List (PEL);
 *  - entries left pending by a crashed consumer are taken over (XCLAIM) once they have been idle
 *    for at least minIdle, and processed by this consumer.
 *
 * Useful Lettuce calls (all on {@code redis}):
 *   xgroupCreate(XReadArgs.StreamOffset.from(stream, "0"), group, XGroupCreateArgs.Builder.mkstream())
 *   xreadgroup(Consumer.from(group, name), XReadArgs.Builder.count(n), XReadArgs.StreamOffset.lastConsumed(stream))
 *   xack(stream, group, id)
 *   xpending(stream, group, Range.create("-", "+"), Limit.from(n))   -> List<PendingMessage>
 *   xclaim(stream, Consumer.from(group, name), minIdleMillis, ids...) -> List<StreamMessage>
 */
public final class StreamWorker {

    private final RedisCommands<String, String> redis;
    private final String stream;
    private final String group;
    private final String name;
    private final EntryHandler handler;

    public StreamWorker(RedisCommands<String, String> redis, String stream, String group, String name,
                        EntryHandler handler) {
        this.redis = redis;
        this.stream = stream;
        this.group = group;
        this.name = name;
        this.handler = handler;
    }

    /** Creates the group (and the stream) if needed. Calling it twice must be harmless. */
    public void ensureGroup() {
        // TODO 1: XGROUP CREATE <stream> <group> 0 MKSTREAM; a RedisBusyException (BUSYGROUP) means "already exists".
        throw new UnsupportedOperationException("TODO: implement ensureGroup");
    }

    /**
     * Reads up to {@code count} NEW entries for this consumer (id ">") and processes them.
     *
     * @return how many entries were processed AND acknowledged
     */
    public int pollOnce(int count) {
        // TODO 2: XREADGROUP with lastConsumed (">"); for each message call process(...)
        throw new UnsupportedOperationException("TODO: implement pollOnce");
    }

    /**
     * Claims entries of ANY consumer in this group that have been pending for at least {@code minIdle},
     * and processes them as this consumer.
     *
     * @return how many reclaimed entries were processed AND acknowledged
     */
    public int recoverPending(Duration minIdle, int count) {
        // TODO 3: XPENDING (extended form) -> keep ids whose idle time >= minIdle
        // TODO 4: XCLAIM those ids with the same minIdle (XCLAIM re-checks idleness atomically, so two
        //         recovering workers cannot both win the same entry), then process each claimed message
        throw new UnsupportedOperationException("TODO: implement recoverPending");
    }

    /** Runs the handler; acknowledges only on success. Returns true when acknowledged. */
    private boolean process(StreamMessage<String, String> message) {
        // TODO 5: try { handler.handle(id, body); xack; return true; } catch (RuntimeException e) { return false; }
        throw new UnsupportedOperationException("TODO: implement process");
    }
}
