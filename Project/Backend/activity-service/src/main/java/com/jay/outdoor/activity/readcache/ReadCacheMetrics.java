package com.jay.outdoor.activity.readcache;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Every read-cache meter in one place, so names and the (bounded) label sets cannot drift. Labels
 * are only: resource, layer, outcome, source, scope, reason, op, stage. Never an event id, a user,
 * a URL or a run id.
 *
 * <p>Prometheus names are the meter names with dots as underscores and {@code _total} on counters,
 * for example {@code otc_cache_requests_total{layer="l1",resource="event_detail",outcome="hit"}}.
 */
@Component
public class ReadCacheMetrics {

    public static final String RESOURCE_DETAIL = "event_detail";
    public static final String RESOURCE_SEATS = "event_seats";
    public static final String RESOURCE_LIST = "event_list";

    private final MeterRegistry registry;
    private final AtomicInteger inflightLocal = new AtomicInteger();
    private final AtomicLong outboxPending = new AtomicLong();

    public ReadCacheMetrics(MeterRegistry registry) {
        this.registry = registry;
        Gauge.builder("otc.cache.rebuild.inflight", inflightLocal, AtomicInteger::get)
                .description("Local single-flight rebuilds currently running in this JVM")
                .register(registry);
        Gauge.builder("otc.cache.invalidation.outbox.pending", outboxPending, AtomicLong::get)
                .description("Unpublished rows of the cache invalidation outbox, as seen by the last relay tick")
                .register(registry);
    }

    // ---- access ------------------------------------------------------------------------------

    /** One lookup in one layer. */
    public void request(String layer, String outcome) {
        registry.counter("otc.cache.requests", "resource", RESOURCE_DETAIL, "layer", layer, "outcome", outcome)
                .increment();
    }

    /** One lookup of the event list cache (layer l1 only). */
    public void listRequest(String outcome) {
        registry.counter("otc.cache.requests", "resource", RESOURCE_LIST, "layer", "l1", "outcome", outcome).increment();
    }

    /** One logical read, by the source that finally served it: l0, l1, l2, origin or coalesced. */
    public void read(String source) {
        registry.counter("otc.cache.reads", "resource", RESOURCE_DETAIL, "source", source).increment();
    }

    public void negativeHit(String layer) {
        registry.counter("otc.cache.negative.hits", "layer", layer).increment();
    }

    public Timer.Sample startRead() {
        return Timer.start(registry);
    }

    public void stopRead(Timer.Sample sample, String source) {
        sample.stop(timer("otc.cache.read.duration", "Duration of a cached event detail read", "resource",
                RESOURCE_DETAIL, "source", source));
    }

    // ---- origin ------------------------------------------------------------------------------

    /** A statement was actually sent to PostgreSQL for the cache. */
    public Timer.Sample originStart(String resource) {
        registry.counter("otc.cache.origin.loads", "resource", resource).increment();
        return Timer.start(registry);
    }

    public void originStop(Timer.Sample sample, String resource) {
        sample.stop(timer("otc.cache.origin.load.duration", "PostgreSQL origin load duration", "resource", resource));
    }

    // ---- single-flight -----------------------------------------------------------------------

    public void leader(String scope) {
        registry.counter("otc.cache.rebuild.leaders", "scope", scope).increment();
    }

    public void follower(String scope) {
        registry.counter("otc.cache.rebuild.followers", "scope", scope).increment();
    }

    public void rebuildFailure(String scope) {
        registry.counter("otc.cache.rebuild.failures", "scope", scope).increment();
    }

    public void rebuildDuration(String scope, Duration d) {
        timer("otc.cache.rebuild.duration", "Duration of a cache rebuild (leader)", "scope", scope).record(d);
    }

    public void rebuildWait(String scope, Duration d) {
        timer("otc.cache.rebuild.wait.duration", "How long a follower waited for the leader", "scope", scope)
                .record(d);
    }

    public void inflightChange(int delta) {
        inflightLocal.addAndGet(delta);
    }

    public int inflight() {
        return inflightLocal.get();
    }

    // ---- distributed lock --------------------------------------------------------------------

    public void lockAcquired() {
        registry.counter("otc.cache.lock.acquired").increment();
    }

    public void lockContention() {
        registry.counter("otc.cache.lock.contention").increment();
    }

    public void lockTimeout() {
        registry.counter("otc.cache.lock.timeout").increment();
    }

    public void lockWait(Duration d) {
        timer("otc.cache.lock.wait.duration", "Time spent waiting for another rebuild leader").record(d);
    }

    /** A holder found that it no longer owns the lock (at release) or at populate. */
    public void ownershipRejected(String where) {
        registry.counter("otc.cache.lock.ownership.rejected", "where", where).increment();
    }

    // ---- fence -------------------------------------------------------------------------------

    public void fenceAccepted() {
        registry.counter("otc.cache.fence.accepted").increment();
    }

    /** reason: stale_version, superseded or not_owner. */
    public void fenceRejected(String reason) {
        registry.counter("otc.cache.fence.rejected", "reason", reason).increment();
    }

    public void fenceAdvanced() {
        registry.counter("otc.cache.fence.advanced").increment();
    }

    public void fenceRecovery() {
        registry.counter("otc.cache.fence.recovery").increment();
    }

    // ---- invalidation ------------------------------------------------------------------------

    public void invalidationPublished() {
        registry.counter("otc.cache.invalidation.published").increment();
    }

    /** source: relay, pubsub, reconcile or cdc (the CDC consumer, see {@code CdcCacheInvalidationConsumer}). */
    public void invalidationProcessed(String source) {
        registry.counter("otc.cache.invalidation.processed", "source", source).increment();
    }

    public void invalidationFailed(String stage) {
        registry.counter("otc.cache.invalidation.failed", "stage", stage).increment();
    }

    /** From the database commit of the change to this JVM applying the invalidation. */
    public void invalidationLag(Duration d) {
        timer("otc.cache.invalidation.lag", "Commit to invalidation applied").record(d);
    }

    public void outboxPending(long n) {
        outboxPending.set(n);
    }

    // ---- degradation -------------------------------------------------------------------------

    public void redisError(String op) {
        registry.counter("otc.cache.redis.errors", "op", op).increment();
    }

    public void redisLatency(String op, Duration d) {
        timer("otc.cache.redis.latency", "Latency of a read-cache Redis call", "op", op).record(d);
    }

    /** An origin load made because Redis could not serve or coordinate. reason: redis_unavailable, lock_timeout. */
    public void fallbackOrigin(String reason) {
        registry.counter("otc.cache.fallback.origin", "reason", reason).increment();
    }

    /** A fallback origin load was refused by the bulkhead. */
    public void fallbackRejected() {
        registry.counter("otc.cache.fallback.rejected").increment();
    }

    private Timer timer(String name, String description, String... tags) {
        return Timer.builder(name).description(description).tags(tags)
                .publishPercentileHistogram()
                .minimumExpectedValue(Duration.ofMillis(1))
                .maximumExpectedValue(Duration.ofSeconds(30))
                .register(registry);
    }

    Counter counter(String name, String... tags) {
        return registry.counter(name, tags);
    }
}
