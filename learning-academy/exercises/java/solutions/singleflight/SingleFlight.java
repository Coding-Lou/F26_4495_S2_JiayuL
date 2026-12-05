package singleflight;

import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;

/** Reference solution for ex.local-single-flight (simplified teaching code). */
public final class SingleFlight<K, V> {

    private final ConcurrentHashMap<K, CompletableFuture<V>> inflight = new ConcurrentHashMap<>();

    public V execute(K key, Duration followerWait, Supplier<V> loader) {
        CompletableFuture<V> mine = new CompletableFuture<>();
        CompletableFuture<V> existing = inflight.putIfAbsent(key, mine);
        return existing == null ? lead(key, mine, loader) : follow(existing, followerWait);
    }

    public int inflight() {
        return inflight.size();
    }

    private V lead(K key, CompletableFuture<V> mine, Supplier<V> loader) {
        try {
            V value = loader.get();
            mine.complete(value);
            return value;
        } catch (RuntimeException | Error e) {
            mine.completeExceptionally(e);   // every follower sees the same failure
            throw e;
        } finally {
            inflight.remove(key, mine);      // remove(key, value): never removes a newer flight
        }
    }

    private V follow(CompletableFuture<V> leader, Duration wait) {
        try {
            return leader.get(wait.toNanos(), TimeUnit.NANOSECONDS);
        } catch (TimeoutException e) {
            // Give up alone. Do NOT call leader.cancel(): other followers still need the result.
            throw new FollowerTimeoutException("leader did not finish within " + wait);
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof RuntimeException re) throw re;
            if (cause instanceof Error err) throw err;
            throw new IllegalStateException(cause);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted while waiting for the leader", e);
        }
    }
}
