package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import com.jay.outdoor.activity.readcache.CacheEnvelope;
import com.jay.outdoor.activity.readcache.CacheRedisUnavailableException;
import com.jay.outdoor.activity.readcache.PopulateResult;
import com.jay.outdoor.activity.readcache.ReadCacheStack;
import com.jay.outdoor.activity.readcache.ReadCacheTestProps;
import io.micrometer.core.instrument.Timer;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The consumer's apply logic on real Redis (no broker): what each kind of record does to the fence, L2 and L1. */
class CdcApplyTests extends AbstractReadCacheTest {

    private CdcMetrics cdcMetrics;

    private CdcCacheInvalidationConsumer consumer(ReadCacheStack s) {
        cdcMetrics = new CdcMetrics(s.registry, () -> true);
        return new CdcCacheInvalidationConsumer(new DebeziumChangeParser(), s.l1, s.l2, s.metrics, cdcMetrics);
    }

    private static byte[] bytes(String json) {
        return json.getBytes(StandardCharsets.UTF_8);
    }

    private double records(ReadCacheStack s, String op, String outcome) {
        return s.count("otc.cdc.records", "op", op, "outcome", outcome);
    }

    @Test
    void anAdvancedRevisionRaisesTheFenceRemovesTheEntryAndClearsL1() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        drain(s);
        assertEquals("a", s.cache.get(id).orElseThrow().title());             // L1 and L2 hold revision 1
        assertEquals(1L, s.l2.dataRevision(id).orElseThrow());
        CdcCacheInvalidationConsumer c = consumer(s);
        double published = s.count("otc.cache.invalidation.published");

        c.handle(bytes(DebeziumRecords.updated(id, 1, 2)), System.currentTimeMillis());

        assertEquals(2L, s.l2.fence(id).orElseThrow());
        assertTrue(s.l2.dataRevision(id).isEmpty(), "the older L2 entry is removed");
        assertTrue(s.l1.get(id).isEmpty(), "this JVM's L1 is cleared first");
        assertEquals(2L, s.l1.watermark(id));
        assertEquals(1.0, records(s, "u", "applied"));
        assertEquals(1.0, s.count("otc.cache.invalidation.processed", "source", "cdc"));
        assertEquals(published + 1, s.count("otc.cache.invalidation.published"));
    }

    @Test
    void anIrrelevantChangeIsSkippedAndTouchesNothing() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        drain(s);
        s.cache.get(id);
        long fence = s.l2.fence(id).orElseThrow();
        CdcCacheInvalidationConsumer c = consumer(s);
        double published = s.count("otc.cache.invalidation.published");

        c.handle(bytes(DebeziumRecords.seatsOnly(id, 1)), System.currentTimeMillis());

        assertEquals(fence, s.l2.fence(id).orElseThrow());
        assertTrue(s.l1.get(id).isPresent());
        assertTrue(s.l2.dataRevision(id).isPresent());
        assertEquals(1.0, records(s, "u", "irrelevant"));
        assertEquals(published, s.count("otc.cache.invalidation.published"));
        assertEquals(0.0, s.count("otc.cache.invalidation.processed", "source", "cdc"));
    }

    @Test
    void aDuplicateIsANoopThatIsStillPublishedSoARetryAfterAFailedPublishReachesTheReplicas() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        double published = s.count("otc.cache.invalidation.published");

        c.handle(bytes(DebeziumRecords.updated(id, 1, 5)), System.currentTimeMillis());
        c.handle(bytes(DebeziumRecords.updated(id, 1, 5)), System.currentTimeMillis());

        assertEquals(5L, s.l2.fence(id).orElseThrow());
        assertEquals(1.0, records(s, "u", "applied"));
        assertEquals(1.0, records(s, "u", "noop"));
        assertEquals(published + 2, s.count("otc.cache.invalidation.published"));
    }

    @Test
    void theDeletionProtocolInvalidatesToOneAboveTheOldRevisionAndRejectsAStaleRebuild() {
        UUID id = newEvent("gone").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        drain(s);
        CacheEnvelope inFlight = s.origin.loadDetail(id);                      // a rebuild that loaded revision 1
        assertEquals(1L, inFlight.revision());
        s.cache.get(id);
        CdcCacheInvalidationConsumer c = consumer(s);

        c.handle(bytes(DebeziumRecords.deleted(id, 1)), System.currentTimeMillis());

        assertEquals(2L, s.l2.fence(id).orElseThrow());
        assertTrue(s.l2.dataRevision(id).isEmpty());
        assertTrue(s.l1.get(id).isEmpty());
        assertEquals(PopulateResult.STALE_VERSION, s.l2.populate(id, inFlight, null));
        assertFalse(s.l1.putIfNewer(inFlight));
        assertEquals(1.0, records(s, "d", "applied"));
    }

    @Test
    void aTombstoneIsCountedAndIgnored() {
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        c.handle(null, System.currentTimeMillis());
        assertEquals(1.0, records(s, "none", "tombstone"));
    }

    @Test
    void anInvalidRecordThrowsAndIsCountedAsInvalid() {
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        assertThrows(InvalidChangeRecordException.class, () -> c.handle(bytes("{broken"), System.currentTimeMillis()));
        assertEquals(1.0, records(s, "unknown", "invalid"));
        assertEquals(1.0, s.count("otc.cdc.failures", "stage", "parse"));
    }

    @Test
    void whenRedisIsDownTheLocalL1IsStillClearedAndTheRecordFailsUntilRedisReturns() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        drain(s);
        s.cache.get(id);
        CdcCacheInvalidationConsumer c = consumer(s);
        s.controls.failRedisReads(Duration.ofSeconds(30));

        assertThrows(CacheRedisUnavailableException.class,
                () -> c.handle(bytes(DebeziumRecords.updated(id, 1, 2)), System.currentTimeMillis()));

        assertTrue(s.l1.get(id).isEmpty(), "committed data must not stay readable in this JVM");
        assertEquals(1.0, s.count("otc.cdc.failures", "stage", "redis"));
        assertEquals(0.0, records(s, "u", "applied"));

        s.controls.clearRedisFault();
        s.l2.resetCircuit();
        c.handle(bytes(DebeziumRecords.updated(id, 1, 2)), System.currentTimeMillis());      // the redelivery
        assertEquals(2L, s.l2.fence(id).orElseThrow());
        assertEquals(1.0, records(s, "u", "applied"));
    }

    @Test
    void latencyIsMeasuredFromTheDatabaseCommitTime() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        long now = System.currentTimeMillis();

        c.handle(bytes(DebeziumRecords.updatedAt(id, 1, 2, now - 400)), now);

        Timer received = s.registry.find("otc.cdc.latency.commit_to_received").timer();
        Timer fence = s.registry.find("otc.cdc.latency.commit_to_fence").timer();
        assertEquals(1, received.count());
        assertEquals(1, fence.count());
        assertTrue(received.totalTime(java.util.concurrent.TimeUnit.MILLISECONDS) >= 400);
        assertTrue(fence.totalTime(java.util.concurrent.TimeUnit.MILLISECONDS) >= 400);
    }

    @Test
    void aCommitTimeInTheFutureFromClockSkewIsRecordedAsZeroNotAnError() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        long now = System.currentTimeMillis();

        c.handle(bytes(DebeziumRecords.updatedAt(id, 1, 2, now + 60_000)), now);

        Timer received = s.registry.find("otc.cdc.latency.commit_to_received").timer();
        assertEquals(1, received.count());
        assertTrue(received.totalTime(java.util.concurrent.TimeUnit.MILLISECONDS) < 1000);
    }

    @Test
    void theCountersMirrorTheMeters() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(ReadCacheTestProps.defaults());
        CdcCacheInvalidationConsumer c = consumer(s);
        c.handle(bytes(DebeziumRecords.updated(id, 1, 2)), System.currentTimeMillis());
        c.handle(bytes(DebeziumRecords.seatsOnly(id, 2)), System.currentTimeMillis());
        c.handle(null, System.currentTimeMillis());

        var counters = cdcMetrics.counters();
        assertEquals(1L, counters.get("applied"));
        assertEquals(1L, counters.get("irrelevant"));
        assertEquals(1L, counters.get("tombstones"));
        assertEquals(Optional.of(false), Optional.of(cdcMetrics.retrying()));
        assertEquals(1.0, s.registry.get("otc.cdc.consumer.running").gauge().value());
    }
}
