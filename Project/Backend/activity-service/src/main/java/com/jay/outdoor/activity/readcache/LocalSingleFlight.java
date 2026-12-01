package com.jay.outdoor.activity.readcache;

import java.time.Duration;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;

/**
 * Per-key request coalescing inside one JVM. The first caller of a key is the LEADER and runs the
 * loader on its own thread; callers that arrive while it runs are FOLLOWERS and share its result.
 * Different keys never wait for each other (there is no global lock).
 *
 * <ul>
 *   <li>The in-flight entry is removed in {@code finally}, after success and after failure, so a
 *       failed rebuild never poisons later calls and the map holds only rebuilds that are running.</li>
 *   <li>A follower that times out gives up alone: the shared future is never cancelled.</li>
 *   <li>A leader failure reaches every follower as the same exception.</li>
 * </ul>
 */
public final class LocalSingleFlight<K, V> {

    public enum Role { LEADER, FOLLOWER }

    public record Flight<V>(V value, Role role) {
    }

    private final ConcurrentHashMap<K, CompletableFuture<V>> inflight = new ConcurrentHashMap<>();
    private final ReadCacheMetrics metrics;
    private final String scope;

    public LocalSingleFlight(ReadCacheMetrics metrics) {
        this(metrics, "local");
    }

    /** {@code scope} is the metric label: "local" for event detail, "local_list" for the list cache. */
    public LocalSingleFlight(ReadCacheMetrics metrics, String scope) {
        this.metrics = metrics;
        this.scope = scope;
    }

    public Flight<V> execute(K key, Duration followerWait, Supplier<V> loader) {
        CompletableFuture<V> mine = new CompletableFuture<>();
        CompletableFuture<V> existing = inflight.putIfAbsent(key, mine);
        if (existing == null) {
            return lead(key, mine, loader);
        }
        return follow(existing, followerWait);
    }

    /** Rebuilds running right now in this JVM. */
    public int inflightCount() {
        return inflight.size();
    }

    private Flight<V> lead(K key, CompletableFuture<V> mine, Supplier<V> loader) {
        metrics.leader(scope);
        metrics.inflightChange(1);
        long start = System.nanoTime();
        try {
            V value = loader.get();
            mine.complete(value);
            return new Flight<>(value, Role.LEADER);
        } catch (Throwable t) {
            metrics.rebuildFailure(scope);
            mine.completeExceptionally(t);
            throw t;
        } finally {
            inflight.remove(key, mine);
            metrics.inflightChange(-1);
            metrics.rebuildDuration(scope, Duration.ofNanos(System.nanoTime() - start));
        }
    }

    private Flight<V> follow(CompletableFuture<V> leader, Duration wait) {
        metrics.follower(scope);
        long start = System.nanoTime();
        try {
            return new Flight<>(leader.get(wait.toNanos(), TimeUnit.NANOSECONDS), Role.FOLLOWER);
        } catch (TimeoutException e) {
            throw new RebuildWaitTimeoutException();
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof RuntimeException re) {
                throw re;
            }
            if (cause instanceof Error err) {
                throw err;
            }
            throw new IllegalStateException(cause);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RebuildWaitTimeoutException();
        } finally {
            metrics.rebuildWait(scope, Duration.ofNanos(System.nanoTime() - start));
        }
    }
}
