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

/** Reference solution for ex.stream-consumer (simplified teaching code). */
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

    public void ensureGroup() {
        try {
            redis.xgroupCreate(XReadArgs.StreamOffset.from(stream, "0"), group, XGroupCreateArgs.Builder.mkstream());
        } catch (RedisBusyException alreadyExists) {
            // BUSYGROUP: the group exists, which is exactly what we wanted.
        }
    }

    public int pollOnce(int count) {
        List<StreamMessage<String, String>> messages = redis.xreadgroup(
                Consumer.from(group, name),
                XReadArgs.Builder.count(count),
                XReadArgs.StreamOffset.lastConsumed(stream));
        int acked = 0;
        for (StreamMessage<String, String> m : messages) {
            if (process(m)) acked++;
        }
        return acked;
    }

    public int recoverPending(Duration minIdle, int count) {
        long minIdleMs = minIdle.toMillis();
        List<PendingMessage> pending = redis.xpending(stream, group, Range.create("-", "+"), Limit.from(count));
        String[] idle = pending.stream()
                .filter(p -> p.getMsSinceLastDelivery() >= minIdleMs)
                .map(PendingMessage::getId)
                .toArray(String[]::new);
        if (idle.length == 0) {
            return 0;
        }
        // XCLAIM checks min-idle again inside Redis, so a concurrent recoverer cannot also take them.
        List<StreamMessage<String, String>> claimed =
                redis.xclaim(stream, Consumer.from(group, name), minIdleMs, idle);
        int acked = 0;
        for (StreamMessage<String, String> m : claimed) {
            if (process(m)) acked++;
        }
        return acked;
    }

    private boolean process(StreamMessage<String, String> message) {
        try {
            handler.handle(message.getId(), message.getBody());
        } catch (RuntimeException e) {
            return false; // stays in the PEL; recovery will retry it later
        }
        redis.xack(stream, group, message.getId());
        return true;
    }
}
