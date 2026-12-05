package fencedpopulate;

import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.api.sync.RedisCommands;

import java.time.Duration;
import java.util.Map;
import java.util.Optional;

/**
 * Exercise ex.fenced-populate: version-fenced cache population in Redis.
 *
 * The race this prevents: a reader loads revision 1 from the database, a writer commits revision 2 and
 * invalidates the cache, then the slow reader writes revision 1 into the cache. Without a fence the
 * stale value stays until its TTL expires.
 *
 * Keys for one item id:
 *   dataKey(id)   HASH { v = revision, b = payload }   with a TTL
 *   fenceKey(id)  STRING highest revision known valid  NO TTL (must outlive the data)
 *
 * Every method that reads-then-writes must be ONE Lua script (atomic in Redis).
 * Lettuce: redis.eval(script, ScriptOutputType.STATUS | INTEGER, new String[]{k1, k2}, a1, a2, ...)
 * Lua: redis.call('GET', k) returns false when the key is missing; convert with tonumber().
 */
public final class FencedCache {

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

    /** Sets the fence only if it does not exist yet (SET NX, no TTL). Returns true when it set it. */
    public boolean initFence(String id, long revision) {
        // TODO 1: SET fenceKey revision NX  (no expiry)
        throw new UnsupportedOperationException("TODO: implement initFence");
    }

    /**
     * Writes the entry only if revision >= fence AND revision >= the revision already cached.
     * If revision > fence, raise the fence to revision. Return FENCE_MISSING (and write nothing) without a fence.
     */
    public PopulateResult populate(String id, long revision, String payload, Duration ttl) {
        // TODO 2: one Lua script: GET fence -> missing? -> compare -> HGET v -> compare -> HSET + PEXPIRE -> maybe SET fence
        //         return a status string and map it to PopulateResult.valueOf(...)
        throw new UnsupportedOperationException("TODO: implement populate");
    }

    /**
     * The database committed {@code revision}: raise the fence to max(fence, revision) (create it if missing)
     * and delete the entry if it is older than {@code revision}. Duplicate and out-of-order calls must be safe.
     */
    public void invalidate(String id, long revision) {
        // TODO 3: one Lua script; an OLDER invalidation must never lower the fence or delete a NEWER entry
        throw new UnsupportedOperationException("TODO: implement invalidate");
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
