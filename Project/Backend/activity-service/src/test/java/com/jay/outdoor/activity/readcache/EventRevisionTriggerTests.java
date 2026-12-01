package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.entity.GroupEvent;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/**
 * The database side of versioning: the revision column and the outbox are maintained by triggers,
 * so every write path (JPA, the native UPDATEs, seed scripts, manual SQL) is covered.
 */
class EventRevisionTriggerTests extends AbstractReadCacheTest {

    private List<Long> outboxRevisions(UUID id) {
        return jdbc.queryForList("SELECT revision FROM cache_invalidation_outbox WHERE resource_id = ? ORDER BY id",
                Long.class, id);
    }

    @Test
    void anInsertStartsAtRevisionOneAndWritesOneOutboxRow() {
        GroupEvent event = newEvent("insert");
        assertEquals(1, revisionOf(event.getId()));
        assertEquals(List.of(1L), outboxRevisions(event.getId()));
    }

    @Test
    void everyMetadataChangeAdvancesTheRevisionByOneAndWritesAnOutboxRow() {
        UUID id = newEvent("meta").getId();
        jdbc.update("UPDATE group_events SET title = 'renamed' WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET description = 'other' WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET capacity = 20 WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET starts_at = starts_at + interval '1 hour', "
                + "ends_at = ends_at + interval '1 hour' WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET registration_closes_at = registration_closes_at - interval '1 hour' WHERE id = ?", id);
        jdbc.update("UPDATE group_events SET status = 'COMPLETED' WHERE id = ?", id);
        assertEquals(7, revisionOf(id));
        assertEquals(List.of(1L, 2L, 3L, 4L, 5L, 6L, 7L), outboxRevisions(id));
    }

    @Test
    void theNativeCancelStatementAdvancesTheRevision() {
        UUID id = newEvent("cancel").getId();
        assertEquals(1, events.tryCancelEvent(id, java.time.Instant.now()));
        assertEquals(2, revisionOf(id));
        assertEquals(0, events.tryCancelEvent(id, java.time.Instant.now()), "already cancelled: no change");
        assertEquals(2, revisionOf(id), "a no-op UPDATE does not advance the revision");
    }

    @Test
    void seatChangesDoNotAdvanceTheRevisionOrWriteOutboxRows() {
        UUID id = newEvent("seats").getId();
        long before = jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ?", Long.class, id);
        // The fixture starts in 30 days; its registration window is [start - 72 h, start - 1 h): day 28 is inside.
        assertEquals(1, events.tryReserveSeat(id, java.time.Instant.now().plus(28, java.time.temporal.ChronoUnit.DAYS)));
        events.tryReleaseSeat(id, java.time.Instant.now());
        jdbc.update("UPDATE group_events SET updated_at = now() WHERE id = ?", id);
        assertEquals(1, revisionOf(id));
        assertEquals(before, jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox WHERE resource_id = ?", Long.class, id));
    }

    @Test
    void aStatementCannotSetTheRevision() {
        UUID id = newEvent("forced").getId();
        jdbc.update("UPDATE group_events SET revision = 99 WHERE id = ?", id);
        assertEquals(1, revisionOf(id), "the trigger owns the column");
        jdbc.update("UPDATE group_events SET title = 'x', revision = 1 WHERE id = ?", id);
        assertEquals(2, revisionOf(id));
    }

    @Test
    void aRolledBackChangeLeavesNoRevisionAndNoOutboxRow() {
        UUID id = newEvent("rollback").getId();
        TransactionTemplate template = new TransactionTemplate(tx);
        assertThrows(IllegalStateException.class, () -> template.executeWithoutResult(status -> {
            jdbc.update("UPDATE group_events SET title = 'never committed' WHERE id = ?", id);
            assertEquals(List.of(1L, 2L), outboxRevisions(id), "visible inside the transaction");
            throw new IllegalStateException("rollback");
        }));
        assertEquals(1, revisionOf(id));
        assertEquals(List.of(1L), outboxRevisions(id), "no invalidation intent for a change that never committed");
    }

    @Test
    void theOutboxRowIsCommittedAtomicallyWithTheChange() {
        UUID id = newEvent("atomic").getId();
        new TransactionTemplate(tx).executeWithoutResult(status ->
                jdbc.update("UPDATE group_events SET title = 'committed' WHERE id = ?", id));
        assertEquals(List.of(1L, 2L), outboxRevisions(id));
    }
}
