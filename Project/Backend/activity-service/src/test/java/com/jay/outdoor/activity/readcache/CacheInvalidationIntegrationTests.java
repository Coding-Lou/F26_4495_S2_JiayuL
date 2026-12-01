package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.support.TestRedis;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Reliable invalidation: outbox, relay, pub/sub, anti-entropy, failure and recovery. */
class CacheInvalidationIntegrationTests extends AbstractReadCacheTest {

    private static String title(ReadCacheStack s, UUID id) {
        return s.cache.get(id).orElseThrow().title();
    }

    private long unpublished() {
        return jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE published_at IS NULL", Long.class);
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

    @Test
    void aCommittedChangeIsVisibleOnlyAfterTheRelayDeliversItAndThenAtOnce() {
        UUID id = newEvent("old").getId();
        ReadCacheStack s = stack(p());
        drain(s);
        assertEquals("old", title(s, id));

        jdbc.update("UPDATE group_events SET title = 'new' WHERE id = ?", id);
        assertEquals("old", title(s, id), "inside the commit-to-invalidation window the cached value is still served");
        assertEquals(1, unpublishedFor(id), "but the intent is already durable in the outbox");

        drain(s);
        assertEquals(0, unpublishedFor(id));
        assertEquals("new", title(s, id));
        assertEquals(2, s.l1.get(id).orElseThrow().revision());
        assertEquals(2, s.l2.fence(id).orElseThrow());
        assertTrue(s.count("otc.cache.invalidation.published") >= 1);
    }

    private long unpublishedFor(UUID id) {
        return jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ? AND published_at IS NULL",
                Long.class, id);
    }

    private static ReadCacheTestProps p() {
        return ReadCacheTestProps.defaults();
    }

    @Test
    void twoInstancesBothDropTheirL1WhenOneRelaysTheInvalidation() throws Exception {
        UUID id = newEvent("before").getId();
        ReadCacheProperties props = p().build();
        ReadCacheStack s1 = stack(props, true);
        ReadCacheStack s2 = stack(props, true);
        awaitSubscribers(s1, 2);
        drain(s1);
        assertEquals("before", title(s1, id));
        assertEquals("before", title(s2, id));                           // served by L2; its own L1 now warm
        assertTrue(s1.l1.get(id).isPresent() && s2.l1.get(id).isPresent());

        jdbc.update("UPDATE group_events SET title = 'after' WHERE id = ?", id);
        long committed = System.nanoTime();
        drain(s1);                                                       // only instance 1 runs the relay

        await("instance 2 dropped its L1 entry through pub/sub", () -> s2.l1.get(id).isEmpty());
        long propagationMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - committed);
        assertTrue(propagationMs < 3000, "propagation took " + propagationMs + " ms");
        assertEquals("after", title(s2, id));
        assertEquals("after", title(s1, id));
        assertTrue(s2.count("otc.cache.invalidation.processed", "source", "pubsub") >= 1);
        assertEquals(2, s2.l1.watermark(id));
    }

    @Test
    void aMissedNotificationLeavesAStaleL1UntilTheAntiEntropySweepHealsIt() {
        UUID id = newEvent("stale").getId();
        ReadCacheProperties props = p().build();
        ReadCacheStack relaying = stack(props, false);
        ReadCacheStack deaf = stack(props, false);                       // never subscribed: it misses every message
        drain(relaying);
        assertEquals("stale", title(deaf, id));

        jdbc.update("UPDATE group_events SET title = 'fresh' WHERE id = ?", id);
        drain(relaying);
        assertEquals("stale", title(deaf, id), "the instance that missed the message still serves the old value");

        long start = System.nanoTime();
        assertEquals(1, deaf.reconciler.sweep(), "the sweep compares L1 with the Redis fence and removes the entry");
        long healMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);
        assertEquals("fresh", title(deaf, id));
        assertTrue(deaf.count("otc.cache.invalidation.processed", "source", "reconcile") >= 1);
        assertTrue(healMs < 1000, "a sweep itself takes milliseconds (" + healMs + " ms); the bound is the sweep interval");
    }

    @Test
    void whileRedisIsDownTheOutboxKeepsTheIntentAndDeliversItAfterRecovery() {
        UUID id = newEvent("a").getId();
        ReadCacheStack s = stack(p());
        drain(s);
        assertEquals("a", title(s, id));
        jdbc.update("UPDATE group_events SET title = 'b' WHERE id = ?", id);

        s.controls.failRedisReads(Duration.ofSeconds(30));
        assertThrows(RuntimeException.class, s.relay::runOnce, "Redis is unreachable: the batch rolls back");
        assertEquals(1, unpublishedFor(id), "the row is still unpublished: nothing was lost");
        // The committed change was applied to THIS JVM's L1 before Redis was tried (local first), so even while
        // Redis is down this instance no longer serves the old title. (Before the review fix this read was "a".)
        assertEquals("b", title(s, id), "the local L1 was invalidated although the Redis part of the batch failed");

        s.controls.clearRedisFault();
        s.l2.resetCircuit();
        drain(s);
        assertEquals(0, unpublishedFor(id));
        assertEquals("b", title(s, id));
    }

    @Test
    void aChangeCommittedJustBeforeACrashIsDeliveredByTheNextInstance() {
        UUID id = newEvent("v1").getId();
        ReadCacheStack before = stack(p());
        drain(before);
        assertEquals("v1", title(before, id));                           // L2 now holds revision 1

        jdbc.update("UPDATE group_events SET title = 'v2' WHERE id = ?", id);   // commit, then the application dies
        before.close();                                                  // (its in-memory state is gone; the outbox row is not)
        assertEquals(1, unpublishedFor(id));

        ReadCacheStack restarted = stack(ReadCacheTestProps.defaults().withNamespace(before.props.namespace()).build(), false);
        assertEquals(1, restarted.l2.get(id).map(CacheEnvelope::revision).orElse(-1L),
                "before the relay runs, Redis still has the obsolete entry");
        drain(restarted);
        assertTrue(restarted.l2.get(id).isEmpty(), "the recovered invalidation removed it");
        assertEquals("v2", title(restarted, id));
    }

    @Test
    void relaysThatShareTheOutboxPublishEveryRowExactlyOnce() throws Exception {
        ReadCacheProperties props = p().build();
        ReadCacheStack a = stack(props, false);
        ReadCacheStack b = stack(props, false);
        drain(a);
        int events = 40;
        for (int i = 0; i < events; i++) newEvent("shared-" + i);
        assertEquals(events, unpublished());

        List<Future<?>> runs = new ArrayList<>();
        for (ReadCacheStack s : List.of(a, b)) {
            runs.add(async(() -> {
                int idle = 0;
                while (idle < 3) {
                    idle = s.relay.runOnce() == 0 ? idle + 1 : 0;
                }
                return null;
            }));
        }
        for (Future<?> f : runs) f.get(30, TimeUnit.SECONDS);
        assertEquals(0, unpublished());
        assertEquals(events, a.count("otc.cache.invalidation.published") + b.count("otc.cache.invalidation.published"),
                "SKIP LOCKED split the rows between the two relays; none was published twice or skipped");
    }
}
