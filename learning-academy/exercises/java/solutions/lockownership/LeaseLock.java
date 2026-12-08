package lockownership;

import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.SetArgs;
import io.lettuce.core.api.sync.RedisCommands;

import java.time.Duration;
import java.util.Optional;
import java.util.UUID;

/** Reference solution for ex.lock-ownership (simplified teaching code). */
public final class LeaseLock {

    /** Compare-and-delete: only the holder of the token may delete the lock. */
    private static final String RELEASE = """
            if redis.call('GET', KEYS[1]) == ARGV[1] then
              return redis.call('DEL', KEYS[1])
            end
            return 0
            """;

    private final RedisCommands<String, String> redis;

    public LeaseLock(RedisCommands<String, String> redis) {
        this.redis = redis;
    }

    public Optional<String> tryAcquire(String key, Duration lease) {
        String token = UUID.randomUUID().toString();
        String reply = redis.set(key, token, SetArgs.Builder.nx().px(lease.toMillis()));
        return "OK".equals(reply) ? Optional.of(token) : Optional.empty();
    }

    public boolean release(String key, String token) {
        Long deleted = redis.eval(RELEASE, ScriptOutputType.INTEGER, new String[]{key}, token);
        return deleted != null && deleted == 1L;
    }
}
