package singleflight;

import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * Exercise ex.local-single-flight: coalesce concurrent loads of the same key inside ONE JVM.
 *
 * Rules:
 *  - The first caller for a key is the LEADER: it runs the loader. Callers that arrive while the leader
 *    is still loading are FOLLOWERS: they wait for the leader's result instead of loading again.
 *  - Different keys never wait for each other (no global lock, no synchronized method).
 *  - A leader failure is delivered to the leader and to every follower, and does not "poison" the key:
 *    the next call after completion runs the loader again.
 *  - A follower waits at most followerWait, then throws FollowerTimeoutException. It must NOT cancel
 *    the leader's work.
 *  - This is not a cache: once a flight has completed, the next call loads again.
 */
public final class SingleFlight<K, V> {

    private final ConcurrentHashMap<K, CompletableFuture<V>> inflight = new ConcurrentHashMap<>();

    public V execute(K key, Duration followerWait, Supplier<V> loader) {
        // TODO 1: CompletableFuture<V> mine = new CompletableFuture<>(); existing = inflight.putIfAbsent(key, mine)
        // TODO 2: existing == null -> lead(...) else follow(existing, followerWait)
        throw new UnsupportedOperationException("TODO: implement execute");
    }

    /** Number of keys currently being loaded (for tests and metrics). */
    public int inflight() {
        return inflight.size();
    }

    // TODO 3: private V lead(K key, CompletableFuture<V> mine, Supplier<V> loader)
    //         run the loader, complete (or completeExceptionally) the future, ALWAYS remove(key, mine) in finally
    // TODO 4: private V follow(CompletableFuture<V> leader, Duration wait)
    //         leader.get(wait) ; TimeoutException -> FollowerTimeoutException ; ExecutionException -> rethrow the cause
}
