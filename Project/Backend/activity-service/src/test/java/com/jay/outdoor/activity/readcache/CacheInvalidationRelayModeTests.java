package com.jay.outdoor.activity.readcache;

import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The polling relay runs only in OUTBOX_RELAY and BOTH; in CDC mode Debezium delivers and the relay only trims. */
class CacheInvalidationRelayModeTests extends AbstractReadCacheTest {

    private ReadCacheProperties props(ReadCacheProperties.Invalidation.Mode mode, Duration retention) {
        return props(mode, retention, true);
    }

    private ReadCacheProperties props(ReadCacheProperties.Invalidation.Mode mode, Duration retention, boolean pollEnabled) {
        ReadCacheProperties base = ReadCacheTestProps.defaults().build();
        return new ReadCacheProperties(true, base.namespace(), base.l1(), base.l2(), base.lock(), base.origin(),
                base.seats(), base.list(), new ReadCacheProperties.Relay(pollEnabled, 200, 100, retention), base.reconcile(),
                new ReadCacheProperties.Invalidation(mode, ReadCacheProperties.Invalidation.defaults().cdc()));
    }

    private long unpublished(UUID id) {
        return jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ? AND published_at IS NULL",
                Long.class, id);
    }

    private UUID changedEvent(ReadCacheStack warmup) {
        drain(warmup);                                  // rows left by other tests
        UUID id = newEvent("relay-mode").getId();
        drain(warmup);
        jdbc.update("UPDATE group_events SET title = 'changed' WHERE id = ?", id);
        assertEquals(1, unpublished(id));
        return id;
    }

    @Test
    void theDefaultModeIsTheRelayAndItPollsAsBefore() {
        assertEquals(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, ReadCacheProperties.Invalidation.defaults().mode());
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, Duration.ofHours(1)), false);
        UUID id = changedEvent(s);

        s.relay.poll();

        assertEquals(0, unpublished(id));
        assertEquals(2L, s.l2.fence(id).orElseThrow());
    }

    @Test
    void bothRunsTheRelay() {
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.BOTH, Duration.ofHours(1)), false);
        UUID id = changedEvent(s);

        s.relay.poll();

        assertEquals(0, unpublished(id));
        assertEquals(2L, s.l2.fence(id).orElseThrow());
    }

    @Test
    void cdcModeDoesNotPollTheRelay() {
        ReadCacheStack warm = stack(props(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, Duration.ofHours(1)), false);
        UUID id = changedEvent(warm);
        ReadCacheStack cdc = stack(props(ReadCacheProperties.Invalidation.Mode.CDC, Duration.ofHours(1)), false);

        cdc.relay.poll();
        cdc.relay.poll();

        assertEquals(1, unpublished(id), "the row stays in the outbox: nothing delivered it");
        assertTrue(cdc.l2.fence(id).isEmpty() || cdc.l2.fence(id).get() < 2);
        assertEquals(0.0, cdc.count("otc.cache.invalidation.processed", "source", "relay"));
    }

    @Test
    void cdcModeOnlyTrimsOutboxRowsOlderThanTheRetentionWhetherOrNotPublished() {
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.CDC, Duration.ofHours(1)), false);
        jdbc.update("DELETE FROM cache_invalidation_outbox");
        UUID id = newEvent("trim").getId();                          // a fresh unpublished row (the trigger wrote it)
        UUID oldId = UUID.randomUUID();
        jdbc.update("INSERT INTO cache_invalidation_outbox (resource_type, resource_id, revision, created_at) "
                + "VALUES ('event', ?, 3, now() - interval '2 hours')", oldId);
        jdbc.update("INSERT INTO cache_invalidation_outbox (resource_type, resource_id, revision, created_at, published_at) "
                + "VALUES ('event', ?, 4, now() - interval '3 hours', now() - interval '3 hours')", oldId);

        assertEquals(2, s.relay.trimNow());

        assertEquals(1, jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox", Long.class));
        assertEquals(1, unpublished(id));
    }

    @Test
    void theTrimIsNotUsedInRelayModeWhichKeepsItsOwnCleanup() {
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, Duration.ofSeconds(1)), false);
        drain(s);
        UUID oldId = UUID.randomUUID();
        jdbc.update("INSERT INTO cache_invalidation_outbox (resource_type, resource_id, revision, created_at) "
                + "VALUES ('event', ?, 3, now() - interval '2 hours')", oldId);

        s.relay.poll();                                              // relay mode: an old UNPUBLISHED row is delivered, not trimmed
        assertEquals(0, unpublished(oldId));
        assertEquals(3L, s.l2.fence(oldId).orElseThrow());
    }

    private void oldRow(int revision) {
        jdbc.update("INSERT INTO cache_invalidation_outbox (resource_type, resource_id, revision, created_at) "
                + "VALUES ('event', ?, ?, now() - interval '2 hours')", UUID.randomUUID(), revision);
    }

    private long oldRows() {
        return jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE created_at < now() - interval '1 hour'",
                Long.class);
    }

    @Test
    void cdcModeTrimsEvenWhenRelayPollingIsSwitchedOff() {
        // relay.pollEnabled=false is how the CDC lab runs the service; the table must still not grow forever.
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.CDC, Duration.ofHours(1), false), false);
        jdbc.update("DELETE FROM cache_invalidation_outbox");
        oldRow(3);
        oldRow(4);
        UUID fresh = newEvent("trim-poll-off").getId();

        s.relay.poll();

        assertEquals(0, oldRows(), "the scheduled tick trims although polling is off");
        assertEquals(1, unpublished(fresh), "a row inside the retention stays, and nothing is delivered");
        assertEquals(0.0, s.count("otc.cache.invalidation.processed", "source", "relay"));
    }

    @Test
    void relayModeWithPollingOffStillDoesNothing() {
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, Duration.ofSeconds(1), false), false);
        drain(s);
        oldRow(3);

        s.relay.poll();

        assertEquals(1, oldRows(), "relay mode keeps its own cleanup; polling off means no work at all");
    }

    @Test
    void theCdcTrimIsBatchedAndBounded() {
        ReadCacheStack s = stack(props(ReadCacheProperties.Invalidation.Mode.CDC, Duration.ofHours(1), false), false);
        jdbc.update("DELETE FROM cache_invalidation_outbox");
        for (int i = 0; i < 5; i++) {
            oldRow(10 + i);
        }

        // 2 rows per statement, at most 2 statements per run: 4 deleted, the run is bounded.
        assertEquals(4, s.relay.trimNow(2, 2));
        assertEquals(1, oldRows());
        // The next run continues and stops at the first short batch.
        assertEquals(1, s.relay.trimNow(2, 2));
        assertEquals(0, oldRows());
        assertEquals(0, s.relay.trimNow(2, 2));
    }
}
