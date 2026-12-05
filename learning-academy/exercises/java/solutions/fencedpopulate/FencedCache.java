package fencedpopulate;

import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.SetArgs;
import io.lettuce.core.api.sync.RedisCommands;

import java.time.Duration;
import java.util.Map;
import java.util.Optional;

/** Reference solution for ex.fenced-populate (simplified teaching code). */
public final class FencedCache {

    // KEYS[1] data hash, KEYS[2] fence; ARGV[1] revision, ARGV[2] payload, ARGV[3] ttl ms
    private static final String POPULATE = """
            local fence = redis.call('GET', KEYS[2])
            if not fence then
              return 'FENCE_MISSING'
            end
            local rev = tonumber(ARGV[1])
            if rev < tonumber(fence) then
              return 'REJECTED_STALE'
            end
            local cached = redis.call('HGET', KEYS[1], 'v')
            if cached and rev < tonumber(cached) then
              return 'REJECTED_STALE'
            end
            redis.call('HSET', KEYS[1], 'v', ARGV[1], 'b', ARGV[2])
            redis.call('PEXPIRE', KEYS[1], ARGV[3])
            if rev > tonumber(fence) then
              redis.call('SET', KEYS[2], ARGV[1])
            end
            return 'STORED'
            """;

    // KEYS[1] data hash, KEYS[2] fence; ARGV[1] committed revision
    private static final String INVALIDATE = """
            local rev = tonumber(ARGV[1])
            local fence = redis.call('GET', KEYS[2])
            if (not fence) or tonumber(fence) < rev then
              redis.call('SET', KEYS[2], ARGV[1])
            end
            local cached = redis.call('HGET', KEYS[1], 'v')
            if cached and tonumber(cached) < rev then
              redis.call('DEL', KEYS[1])
            end
            return 1
            """;

    private final RedisCommands<String, String> redis;

    public FencedCache(RedisCommands<String, String> redis) {
        this.redis = redis;
    }

    static String dataKey(String id) {
        return "fc:data:" + id;
    }

    static String fenceKey(String id) {
        return "fc:fence:" + id;
    }

    public boolean initFence(String id, long revision) {
        return "OK".equals(redis.set(fenceKey(id), Long.toString(revision), SetArgs.Builder.nx()));
    }

    public PopulateResult populate(String id, long revision, String payload, Duration ttl) {
        String status = redis.eval(POPULATE, ScriptOutputType.STATUS,
                new String[]{dataKey(id), fenceKey(id)},
                Long.toString(revision), payload, Long.toString(ttl.toMillis()));
        return PopulateResult.valueOf(status);
    }

    public void invalidate(String id, long revision) {
        redis.eval(INVALIDATE, ScriptOutputType.INTEGER,
                new String[]{dataKey(id), fenceKey(id)}, Long.toString(revision));
    }

    public Optional<Cached> get(String id) {
        Map<String, String> h = redis.hgetall(dataKey(id));
        if (h == null || h.isEmpty()) {
            return Optional.empty();
        }
        return Optional.of(new Cached(Long.parseLong(h.get("v")), h.get("b")));
    }

    public Optional<Long> fence(String id) {
        return Optional.ofNullable(redis.get(fenceKey(id))).map(Long::parseLong);
    }
}
