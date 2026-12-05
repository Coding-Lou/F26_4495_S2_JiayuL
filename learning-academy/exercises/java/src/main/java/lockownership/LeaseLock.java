package lockownership;

import io.lettuce.core.ScriptOutputType;
import io.lettuce.core.SetArgs;
import io.lettuce.core.api.sync.RedisCommands;

import java.time.Duration;
import java.util.Optional;
import java.util.UUID;

/**
 * Exercise ex.lock-ownership: a Redis lease lock with an owner token.
 *
 * Rules:
 *  - Acquire with ONE atomic command: SET key token NX PX leaseMillis. Never SETNX followed by PEXPIRE
 *    (a crash between them leaves a lock that never expires).
 *  - The token is a fresh random value per acquisition; it is the proof of ownership.
 *  - Release only if the lock still holds YOUR token, and do the compare and the delete atomically
 *    (a Lua script). A plain DEL can delete the lock of a successor that acquired it after your lease
 *    expired.
 *  - A lease is NOT mutual exclusion forever: if the owner stalls past the lease, someone else can
 *    acquire it. Code that writes shared state must also be fenced (see ex.fenced-populate).
 *
 * Lettuce: redis.set(key, value, SetArgs.Builder.nx().px(ms)) returns "OK" or null;
 *          redis.eval(script, ScriptOutputType.INTEGER, new String[]{key}, token) returns a Long.
 */
public final class LeaseLock {

    private final RedisCommands<String, String> redis;

    public LeaseLock(RedisCommands<String, String> redis) {
        this.redis = redis;
    }

    /** Returns the owner token when acquired, empty when someone else holds the lock. */
    public Optional<String> tryAcquire(String key, Duration lease) {
        // TODO 1: String token = UUID.randomUUID().toString(); SET NX PX; "OK" -> Optional.of(token)
        throw new UnsupportedOperationException("TODO: implement tryAcquire");
    }

    /** Deletes the lock only if it still holds {@code token}. Returns true when it deleted it. */
    public boolean release(String key, String token) {
        // TODO 2: write the compare-and-delete Lua script and run it with EVAL
        throw new UnsupportedOperationException("TODO: implement release");
    }
}
