package com.jay.outdoor.activity.readcache;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

import java.time.Duration;

/**
 * Configuration of the Group Event read cache ({@code activity.read-cache.*}). Every value is an
 * initial experimental default, not a production assumption; each one can be overridden by an
 * environment variable through Spring's relaxed binding (for example
 * {@code ACTIVITY_READ_CACHE_L1_TTL=30s}).
 *
 * @param enabled   when false the detail read goes straight to PostgreSQL (the pre-cache behaviour)
 * @param namespace prefix of every Redis key of the read cache; it carries the schema version
 *                  ({@code v1}), so an incompatible deployment moves to {@code v2} and never reads
 *                  old entries. It is separate from the admission keys ({@code groupevent:*}).
 */
@ConfigurationProperties(prefix = "activity.read-cache")
public record ReadCacheProperties(
        @DefaultValue("true") boolean enabled,
        @DefaultValue("otc:read-cache:v1") String namespace,
        @DefaultValue L1 l1,
        @DefaultValue L2 l2,
        @DefaultValue Lock lock,
        @DefaultValue Origin origin,
        @DefaultValue Seats seats,
        @DefaultValue ListCache list,
        @DefaultValue Relay relay,
        @DefaultValue Reconcile reconcile
) {

    /** Caffeine, per JVM. */
    public record L1(
            @DefaultValue("5000") long maxSize,
            @DefaultValue("15s") Duration ttl,
            @DefaultValue("3s") Duration negativeTtl,
            /** How long the "highest revision seen" watermark of a key is remembered; must exceed any rebuild. */
            @DefaultValue("10m") Duration watermarkRetention,
            @DefaultValue("100000") long watermarkMaxSize
    ) {
    }

    /** Redis, shared by every instance. */
    public record L2(
            @DefaultValue("180s") Duration ttl,
            /** Fraction of the TTL added or removed at random (0.2 = plus or minus 20 %). */
            @DefaultValue("0.2") double ttlJitter,
            @DefaultValue("10s") Duration negativeTtl,
            /** Bounded timeouts of the dedicated read-cache connection (the admission path keeps its own). */
            @DefaultValue("300ms") Duration commandTimeout,
            @DefaultValue("500ms") Duration connectTimeout,
            /** Consecutive Redis failures that open the circuit (Redis is skipped for {@code circuitOpen}). */
            @DefaultValue("3") int circuitFailures,
            @DefaultValue("2s") Duration circuitOpen
    ) {
    }

    /** The distributed rebuild lock. A lease, not a guarantee: see the fence. */
    public record Lock(
            @DefaultValue("5s") Duration lease,
            /** How long a follower waits for the leader's entry to appear in Redis. */
            @DefaultValue("2s") Duration followerWait,
            @DefaultValue("15ms") Duration pollMin,
            @DefaultValue("60ms") Duration pollMax
    ) {
    }

    /** PostgreSQL origin loads. */
    public record Origin(
            /** Concurrent origin loads allowed in one JVM (the bulkhead that bounds database amplification). */
            @DefaultValue("8") int maxConcurrent,
            @DefaultValue("3s") Duration acquireTimeout,
            @DefaultValue("3s") Duration queryTimeout,
            /** A local follower waits at most this long for the local leader. */
            @DefaultValue("5s") Duration localFollowerWait,
            /** Origin load attempts when Redis rejects a population as stale. */
            @DefaultValue("2") int maxAttempts
    ) {
    }

    /** The volatile seat count: short, local, never fenced. */
    public record Seats(
            @DefaultValue("1s") Duration ttl,
            @DefaultValue("5000") long maxSize
    ) {
    }

    /**
     * The event LIST cache (P1): local to the JVM, bounded in keys, short TTL. A list page contains
     * {@code registeredCount}, so it is never held for long, and an invalidation of ANY event bumps
     * a local epoch that makes every cached page obsolete at once (no key scan).
     */
    public record ListCache(
            @DefaultValue("200") long maxSize,
            @DefaultValue("5s") Duration ttl,
            /** Pages above this index are not cached (the number of distinct keys stays bounded). */
            @DefaultValue("9") int maxPage
    ) {
    }

    /** Outbox relay: PostgreSQL outbox to Redis fence, Redis pub/sub and this JVM's L1. */
    public record Relay(
            @DefaultValue("true") boolean pollEnabled,
            @DefaultValue("200") long delayMs,
            @DefaultValue("100") int batchSize,
            @DefaultValue("1h") Duration retention
    ) {
    }

    /** Anti-entropy: L1 entries are compared with the Redis fence, so a lost pub/sub message heals quickly. */
    public record Reconcile(
            @DefaultValue("true") boolean enabled,
            @DefaultValue("3000") long intervalMs,
            @DefaultValue("500") int batchSize
    ) {
    }
}
