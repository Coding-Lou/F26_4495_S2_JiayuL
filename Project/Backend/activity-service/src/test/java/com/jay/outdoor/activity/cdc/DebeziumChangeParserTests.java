package com.jay.outdoor.activity.cdc;

import org.junit.jupiter.api.Test;

import java.nio.charset.StandardCharsets;
import java.util.OptionalLong;
import java.util.UUID;

import static com.jay.outdoor.activity.cdc.DebeziumRecords.COMMIT_MS;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class DebeziumChangeParserTests {

    private final DebeziumChangeParser parser = new DebeziumChangeParser();
    private final UUID id = UUID.fromString("3f6f1c1e-2f6b-4d6e-9d1b-0a5d2f5b7c11");

    private ChangeEvent change(String json) {
        return assertInstanceOf(ChangeEvent.class, parser.parse(json));
    }

    @Test
    void aCreateInvalidatesToTheNewRevision() {
        ChangeEvent event = change(DebeziumRecords.created(id, 1));
        assertEquals(ChangeEvent.Op.CREATE, event.op());
        assertEquals(id, event.id());
        assertNull(event.beforeRevision());
        assertEquals(1L, event.afterRevision());
        assertEquals(COMMIT_MS, event.sourceTsMs());
        assertEquals(COMMIT_MS + 25, event.tsMs());
        assertFalse(event.snapshot());
        assertEquals(OptionalLong.of(1), event.invalidationRevision());
    }

    @Test
    void aSnapshotReadIsFlaggedAndInvalidatesLikeACreate() {
        ChangeEvent event = change(DebeziumRecords.snapshotRead(id, 4));
        assertEquals(ChangeEvent.Op.READ, event.op());
        assertTrue(event.snapshot());
        assertEquals(OptionalLong.of(4), event.invalidationRevision());
    }

    @Test
    void anUpdateThatAdvancedTheRevisionInvalidates() {
        ChangeEvent event = change(DebeziumRecords.updated(id, 4, 5));
        assertEquals(4L, event.beforeRevision());
        assertEquals(5L, event.afterRevision());
        assertEquals(OptionalLong.of(5), event.invalidationRevision());
    }

    @Test
    void anUpdateWithTheSameRevisionIsIrrelevant() {
        ChangeEvent event = change(DebeziumRecords.seatsOnly(id, 7));
        assertEquals(OptionalLong.empty(), event.invalidationRevision());
    }

    @Test
    void anUpdateWithoutAnOldRowInvalidates() {
        assertEquals(OptionalLong.of(9), change(DebeziumRecords.updatedWithoutBefore(id, 9)).invalidationRevision());
    }

    @Test
    void anUpdateWhoseOldRowHasNoRevisionInvalidates() {
        String json = "{\"before\":{\"id\":\"" + id + "\"},\"after\":{\"id\":\"" + id + "\",\"revision\":3},\"op\":\"u\"}";
        ChangeEvent event = change(json);
        assertNull(event.beforeRevision());
        assertEquals(OptionalLong.of(3), event.invalidationRevision());
        assertNull(event.sourceTsMs());
        assertNull(event.tsMs());
    }

    @Test
    void aDecreasedRevisionIsAppliedNotHiddenAsIrrelevant() {
        // The revision trigger never lowers it; if it happens the fence ignores a lower value anyway.
        assertEquals(OptionalLong.of(3), change(DebeziumRecords.updated(id, 5, 3)).invalidationRevision());
    }

    @Test
    void aDeleteInvalidatesToTheOldRevisionPlusOne() {
        ChangeEvent event = change(DebeziumRecords.deleted(id, 5));
        assertEquals(ChangeEvent.Op.DELETE, event.op());
        assertNull(event.afterRevision());
        assertEquals(id, event.id());
        assertEquals(OptionalLong.of(6), event.invalidationRevision());
    }

    @Test
    void aDeleteWithoutAnOldRevisionIsInvalid() {
        String noRevision = "{\"before\":{\"id\":\"" + id + "\",\"status\":\"OPEN\"},\"after\":null,\"op\":\"d\"}";
        assertThrows(InvalidChangeRecordException.class, () -> parser.parse(noRevision));
        String noBefore = "{\"before\":null,\"after\":null,\"op\":\"d\"}";
        assertThrows(InvalidChangeRecordException.class, () -> parser.parse(noBefore));
    }

    @Test
    void aNullValueIsATombstone() {
        assertInstanceOf(ParsedRecord.Tombstone.class, parser.parse((byte[]) null));
        assertInstanceOf(ParsedRecord.Tombstone.class, parser.parse((String) null));
    }

    @Test
    void anEmptyValueIsInvalidNotATombstone() {
        assertThrows(InvalidChangeRecordException.class, () -> parser.parse(new byte[0]));
    }

    @Test
    void theSchemaPayloadWrapperIsTolerated() {
        ChangeEvent event = change(DebeziumRecords.withSchemaWrapper(DebeziumRecords.updated(id, 1, 2)));
        assertEquals(OptionalLong.of(2), event.invalidationRevision());
        assertEquals(COMMIT_MS, event.sourceTsMs());
    }

    @Test
    void numbersMayArriveAsStrings() {
        String json = "{\"before\":{\"id\":\"" + id + "\",\"revision\":\"4\"},\"after\":{\"id\":\"" + id
                + "\",\"revision\":\"5\"},\"source\":{\"ts_ms\":\"1795600000123\"},\"op\":\"u\",\"ts_ms\":\"1795600000150\"}";
        ChangeEvent event = change(json);
        assertEquals(4L, event.beforeRevision());
        assertEquals(5L, event.afterRevision());
        assertEquals(COMMIT_MS, event.sourceTsMs());
        assertEquals(COMMIT_MS + 27, event.tsMs());
    }

    @Test
    void aRevisionBeyondTheIntRangeIsAFullLong() {
        long big = 5_000_000_000L;
        ChangeEvent event = change(DebeziumRecords.updated(id, big, big + 1));
        assertEquals(big + 1, event.invalidationRevision().getAsLong());
        assertEquals(OptionalLong.empty(), change(DebeziumRecords.seatsOnly(id, big)).invalidationRevision());
    }

    @Test
    void snapshotFlagVariants() {
        for (String flag : new String[]{"true", "first", "first_in_data_collection", "last", "last_in_data_collection", "incremental"}) {
            String json = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"source\":{\"snapshot\":\"" + flag
                    + "\"},\"op\":\"c\"}";
            assertTrue(change(json).snapshot(), flag);
        }
        String no = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"source\":{\"snapshot\":\"false\"},\"op\":\"c\"}";
        assertFalse(change(no).snapshot());
        String bool = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"source\":{\"snapshot\":true},\"op\":\"c\"}";
        assertTrue(change(bool).snapshot());
    }

    @Test
    void aMissingSourceIsTolerated() {
        String json = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":2},\"op\":\"c\"}";
        ChangeEvent event = change(json);
        assertNull(event.sourceTsMs());
        assertEquals(OptionalLong.of(2), event.invalidationRevision());
    }

    @Test
    void unknownColumnsAreIgnored() {
        String json = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":2,\"new_column\":{\"x\":1}},\"op\":\"c\",\"extra\":[1,2]}";
        assertEquals(OptionalLong.of(2), change(json).invalidationRevision());
    }

    @Test
    void malformedAndWrongShapedRecordsAreInvalid() {
        String[] invalid = {
                "not json",
                "{\"before\":",
                "[]",
                "42",
                "\"text\"",
                "{}",
                "{\"op\":\"c\"}",                                                                           // no row
                "{\"before\":null,\"after\":{\"revision\":1},\"op\":\"c\"}",                                // no id
                "{\"before\":null,\"after\":{\"id\":\"\",\"revision\":1},\"op\":\"c\"}",                    // blank id
                "{\"before\":null,\"after\":{\"id\":\"nope\",\"revision\":1},\"op\":\"c\"}",                // not a UUID
                "{\"before\":null,\"after\":{\"id\":7,\"revision\":1},\"op\":\"c\"}",                       // id not text
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\"},\"op\":\"c\"}",                         // no revision
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":null},\"op\":\"c\"}",       // null revision
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1.5},\"op\":\"c\"}",        // not an integer
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":\"abc\"},\"op\":\"c\"}",    // not a number
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":-1},\"op\":\"c\"}",         // negative
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":99999999999999999999},\"op\":\"c\"}", // beyond long
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":true},\"op\":\"c\"}",       // boolean
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"op\":\"t\"}",          // truncate: unsupported
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"op\":\"x\"}",
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"op\":5}",
                "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":1},\"source\":{\"ts_ms\":\"soon\"},\"op\":\"c\"}",
        };
        for (String json : invalid) {
            assertThrows(InvalidChangeRecordException.class, () -> parser.parse(json), json);
            assertThrows(InvalidChangeRecordException.class, () -> parser.parse(json.getBytes(StandardCharsets.UTF_8)), json);
        }
    }

    @Test
    void theExceptionNeverCarriesTheRecordBody() {
        String secret = "{\"before\":null,\"after\":{\"id\":\"" + id + "\",\"revision\":\"SECRET-TOKEN\"},\"op\":\"c\"}";
        InvalidChangeRecordException e = assertThrows(InvalidChangeRecordException.class, () -> parser.parse(secret));
        assertFalse(String.valueOf(e.getMessage()).contains("SECRET-TOKEN"));
        assertFalse(String.valueOf(e.getMessage()).contains(id.toString()));
    }
}
