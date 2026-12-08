package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import com.jay.outdoor.activity.readcache.CacheEnvelope;
import com.jay.outdoor.activity.readcache.PopulateResult;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import com.jay.outdoor.activity.readcache.ReadCacheStack;
import com.jay.outdoor.activity.readcache.ReadCacheTestProps;
import com.jay.outdoor.activity.support.TestRedis;
import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Mode BOTH: the polling relay and the CDC consumer apply the same committed changes, duplicated and
 * reordered. Whatever the order, the Redis fence never decreases, a stale in-flight rebuild cannot
 * populate after the fence advanced, and L1 and L2 end at the final revision.
 */
class CdcBothModeIdempotenceTests extends AbstractReadCacheTest {

    private static byte[] bytes(String json) {
        return json.getBytes(StandardCharsets.UTF_8);
    }

    private void awaitSubscribers(ReadCacheStack any, int expected) {
        String channel = any.keys.channel();
        await(expected + " subscribers on the invalidation channel", () -> {
            try {
                String out = TestRedis.INSTANCE.execInContainer("redis-cli", "PUBSUB", "NUMSUB", channel).getStdout();
                String[] lines = out.trim().split("\\R");
                return lines.length >= 2 && Long.parseLong(lines[1].trim()) >= expected;
            } catch (Exception e) {
                return false;
            }
        });
    }

    private void bumpTo(UUID id, int revision) {
        for (long i = revisionOf(id); i < revision; i++) {
            jdbc.update("UPDATE group_events SET title = ? WHERE id = ?", "title-" + (i + 1), id);
        }
        assertEquals((long) revision, revisionOf(id));
    }

    private enum Step { CDC, RELAY }

    private record Delivery(Step via, long before, long after) {
        static Delivery cdc(long before, long after) {
            return new Delivery(Step.CDC, before, after);
        }

        static Delivery relay() {
            return new Delivery(Step.RELAY, 0, 0);
        }
    }

    /** Runs the deliveries in order against two instances; checks the invariants after every step. */
    private void run(String name, List<Delivery> deliveries) {
        UUID id = newEvent(name).getId();
        ReadCacheProperties props = ReadCacheTestProps.defaults().build();
        ReadCacheStack s1 = stack(props, true);
        ReadCacheStack s2 = stack(props, true);
        awaitSubscribers(s1, 2);
        drain(s1);                                              // earlier tests leave outbox rows behind
        s1.cache.get(id);
        s2.cache.get(id);                                       // both instances hold revision 1 in L1, Redis too
        CacheEnvelope inFlight = s1.origin.loadDetail(id);      // a rebuild that read revision 1 and is still running
        bumpTo(id, 13);                                         // 12 committed changes; the outbox now holds revisions 2..13

        CdcCacheInvalidationConsumer cdc = new CdcCacheInvalidationConsumer(new DebeziumChangeParser(), s1.l1, s1.l2,
                s1.metrics, new CdcMetrics(s1.registry, () -> true));
        long fence = s1.l2.fence(id).orElse(0L);
        List<Long> fences = new ArrayList<>();
        for (Delivery d : deliveries) {
            if (d.via() == Step.CDC) {
                cdc.handle(bytes(DebeziumRecords.updated(id, d.before(), d.after())), System.currentTimeMillis());
            } else {
                drain(s1);                                      // the relay publishes the whole outbox, in order
            }
            long now = s1.l2.fence(id).orElseThrow();
            assertTrue(now >= fence, "the fence went down from " + fence + " to " + now + " after " + d);
            fence = now;
            fences.add(now);
        }

        assertEquals(13L, s1.l2.fence(id).orElseThrow(), "fences seen: " + fences);
        assertEquals(PopulateResult.STALE_VERSION, s1.l2.populate(id, inFlight, null), "a stale rebuild must not populate Redis");
        assertFalse(s1.l1.putIfNewer(inFlight), "a stale rebuild must not populate L1");
        await("the other replica's L1 watermark reached 13 (pub/sub)", () -> s2.l1.watermark(id) == 13);
        assertTrue(s1.l1.get(id).isEmpty() && s2.l1.get(id).isEmpty(), "neither L1 holds an older entry");
        assertTrue(s1.l2.dataRevision(id).isEmpty(), "L2 holds no entry older than the fence");

        // The next read rebuilds from the origin at the final revision, into L1 and L2.
        assertEquals("title-13", s1.cache.get(id).orElseThrow().title());
        assertEquals(13L, s1.l1.get(id).orElseThrow().revision());
        assertEquals(13L, s1.l2.dataRevision(id).orElseThrow());
        assertEquals("title-13", s2.cache.get(id).orElseThrow().title());
        assertEquals(13L, s2.l1.get(id).orElseThrow().revision());
        assertEquals(13L, s1.l2.fence(id).orElseThrow());
    }

    @Test
    void outOfOrderDuplicatedRevisionsThroughTheConsumerEndAtTheLastRevision() {
        run("cdc-only", List.of(Delivery.cdc(9, 10), Delivery.cdc(11, 12), Delivery.cdc(10, 11),
                Delivery.cdc(11, 12), Delivery.cdc(12, 13)));
    }

    @Test
    void theRelayFirstThenTheConsumerAppliesTheSameChangesHarmlessly() {
        run("relay-then-cdc", List.of(Delivery.relay(), Delivery.cdc(9, 10), Delivery.cdc(11, 12), Delivery.cdc(10, 11),
                Delivery.cdc(12, 13)));
    }

    @Test
    void theConsumerFirstThenTheRelayInterleavedWithDuplicates() {
        run("cdc-then-relay", List.of(Delivery.cdc(9, 10), Delivery.cdc(11, 12), Delivery.cdc(10, 11), Delivery.relay(),
                Delivery.cdc(11, 12), Delivery.cdc(12, 13), Delivery.relay()));
    }

    @Test
    void theRelayInTheMiddleOfAnOutOfOrderSequence() {
        run("interleaved", List.of(Delivery.cdc(11, 12), Delivery.relay(), Delivery.cdc(9, 10), Delivery.cdc(12, 13),
                Delivery.cdc(10, 11), Delivery.relay(), Delivery.cdc(11, 12)));
    }
}
