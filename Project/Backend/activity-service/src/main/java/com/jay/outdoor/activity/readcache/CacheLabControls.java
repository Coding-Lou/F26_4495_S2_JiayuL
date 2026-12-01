package com.jay.outdoor.activity.readcache;

import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Controlled-experiment switches for the Performance Lab and for deterministic tests. In a normal
 * run every switch is in its neutral position: strategy {@link Strategy#FULL}, no gate, no fault.
 * They can only be changed through {@code CacheLabController} (exists only when
 * {@code activity.perf-lab.enabled=true}, key protected, never routed by any ingress; the compose file publishes the port on 127.0.0.1 only) or directly by tests.
 * They never touch registration admission.
 */
@Component
public class CacheLabControls {

    /** What the read path does. Anything but FULL exists only to measure a baseline. */
    public enum Strategy {
        /** Four layers, local and distributed single-flight (production behaviour). */
        FULL,
        /** Four layers and local single-flight, no distributed lock. */
        LOCAL_SINGLE_FLIGHT,
        /** Caches without any coalescing: the thundering-herd baseline. */
        UNCOALESCED,
        /** No cache at all: every read goes to PostgreSQL. */
        UNCACHED
    }

    /** One armed pause: the next rebuild of the event stops after its origin load, before it populates. */
    public static final class Gate {
        private final CountDownLatch released = new CountDownLatch(1);
        private final CountDownLatch reached = new CountDownLatch(1);
        private final AtomicBoolean claimed = new AtomicBoolean();
        private volatile long loadedRevision = -1;
        private volatile Instant reachedAt;
        private volatile Instant releasedAt;

        public boolean reached() {
            return reached.getCount() == 0;
        }

        public boolean awaitReached(Duration timeout) throws InterruptedException {
            return reached.await(timeout.toMillis(), TimeUnit.MILLISECONDS);
        }

        public long loadedRevision() {
            return loadedRevision;
        }

        public Instant reachedAt() {
            return reachedAt;
        }

        public Instant releasedAt() {
            return releasedAt;
        }

        public boolean isReleased() {
            return released.getCount() == 0;
        }
    }

    private static final Duration MAX_PAUSE = Duration.ofSeconds(30);
    private static final Duration MAX_REDIS_FAULT = Duration.ofSeconds(120);

    private volatile Strategy strategy = Strategy.FULL;
    private volatile long redisFaultUntilMillis;
    private volatile long dropInvalidationsUntilMillis;
    private volatile boolean reconcileEnabled = true;
    private final Map<UUID, Gate> gates = new ConcurrentHashMap<>();

    public Strategy strategy() {
        return strategy;
    }

    public void strategy(Strategy next) {
        this.strategy = next == null ? Strategy.FULL : next;
    }

    // ---- simulated read-cache Redis outage -----------------------------------------------------

    /**
     * Makes every READ-CACHE Redis call fail for {@code duration} (at most two minutes, then it
     * ends by itself). It is applied at the read-cache client only: the admission connection and
     * Redis itself are untouched.
     */
    public void failRedisReads(Duration duration) {
        Duration bounded = duration.compareTo(MAX_REDIS_FAULT) > 0 ? MAX_REDIS_FAULT : duration;
        this.redisFaultUntilMillis = System.currentTimeMillis() + bounded.toMillis();
    }

    public void clearRedisFault() {
        this.redisFaultUntilMillis = 0;
    }

    public boolean redisFaultActive() {
        return System.currentTimeMillis() < redisFaultUntilMillis;
    }

    // ---- simulated loss of invalidation notifications -------------------------------------------

    /**
     * This instance ignores pub/sub invalidation messages for {@code duration} (at most two
     * minutes): a SIMULATED missed notification, applied at the subscriber. Redis, the outbox and the
     * other instances are untouched.
     */
    public void dropInvalidations(Duration duration) {
        Duration bounded = duration.compareTo(MAX_REDIS_FAULT) > 0 ? MAX_REDIS_FAULT : duration;
        this.dropInvalidationsUntilMillis = System.currentTimeMillis() + bounded.toMillis();
    }

    public void stopDroppingInvalidations() {
        this.dropInvalidationsUntilMillis = 0;
    }

    public boolean droppingInvalidations() {
        return System.currentTimeMillis() < dropInvalidationsUntilMillis;
    }

    /** Switches the anti-entropy sweep of this instance on or off (default on). */
    public void reconcileEnabled(boolean enabled) {
        this.reconcileEnabled = enabled;
    }

    public boolean reconcileEnabled() {
        return reconcileEnabled;
    }

    // ---- rebuild gate (deterministic race experiments) -----------------------------------------

    /** Arms a one-shot pause for the next rebuild of {@code id}. */
    public Gate arm(UUID id) {
        Gate gate = new Gate();
        gates.put(id, gate);
        return gate;
    }

    public Gate gate(UUID id) {
        return gates.get(id);
    }

    /** Lets a paused rebuild continue and disarms the gate. */
    public void release(UUID id) {
        Gate gate = gates.remove(id);
        if (gate != null) {
            gate.releasedAt = Instant.now();
            gate.released.countDown();
        }
    }

    /** Called by the rebuild after its origin load. Blocks only when armed, and only the first rebuild. */
    void beforePopulate(UUID id, long loadedRevision) {
        Gate gate = gates.get(id);
        if (gate == null || !gate.claimed.compareAndSet(false, true)) {
            return;
        }
        gate.loadedRevision = loadedRevision;
        gate.reachedAt = Instant.now();
        gate.reached.countDown();
        try {
            gate.released.await(MAX_PAUSE.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
