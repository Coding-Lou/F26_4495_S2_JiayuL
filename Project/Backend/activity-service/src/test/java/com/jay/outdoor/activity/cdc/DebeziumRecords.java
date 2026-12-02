package com.jay.outdoor.activity.cdc;

import java.util.UUID;

/**
 * Debezium 3.x JSON records of {@code group_events} (schemas disabled, REPLICA IDENTITY FULL, only the
 * columns id, revision, status, seats_taken, capacity, updated_at), shaped like what the connector emits:
 * UUIDs as strings, BIGINT as numbers, timestamps as epoch microseconds, {@code source} with the
 * database commit time. Used by the parser and the consumer tests.
 */
public final class DebeziumRecords {

    public static final long COMMIT_MS = 1_795_600_000_123L;

    private DebeziumRecords() {
    }

    private static String row(UUID id, long revision, int seatsTaken) {
        return "{\"id\":\"" + id + "\",\"revision\":" + revision + ",\"status\":\"OPEN\",\"seats_taken\":" + seatsTaken
                + ",\"capacity\":10,\"updated_at\":1795599999000000}";
    }

    private static String source(String snapshot, long commitMs) {
        return "{\"version\":\"3.5.2.Final\",\"connector\":\"postgresql\",\"name\":\"otc\",\"ts_ms\":" + commitMs
                + ",\"snapshot\":\"" + snapshot + "\",\"db\":\"activity_db\",\"sequence\":\"[\\\"100\\\",\\\"200\\\"]\","
                + "\"ts_us\":" + commitMs * 1000 + ",\"ts_ns\":" + commitMs * 1_000_000 + ",\"schema\":\"public\","
                + "\"table\":\"group_events\",\"txId\":742,\"lsn\":23456,\"xmin\":null}";
    }

    private static String envelope(String before, String after, String op, String snapshot, long commitMs) {
        return "{\"before\":" + before + ",\"after\":" + after + ",\"source\":" + source(snapshot, commitMs)
                + ",\"transaction\":null,\"op\":\"" + op + "\",\"ts_ms\":" + (commitMs + 25)
                + ",\"ts_us\":" + (commitMs + 25) * 1000 + ",\"ts_ns\":" + (commitMs + 25) * 1_000_000 + "}";
    }

    public static String created(UUID id, long revision) {
        return envelope("null", row(id, revision, 0), "c", "false", COMMIT_MS);
    }

    public static String snapshotRead(UUID id, long revision) {
        return envelope("null", row(id, revision, 3), "r", "true", COMMIT_MS);
    }

    /** An update that moved the revision (a metadata change). */
    public static String updated(UUID id, long beforeRevision, long afterRevision) {
        return envelope(row(id, beforeRevision, 2), row(id, afterRevision, 2), "u", "false", COMMIT_MS);
    }

    /** An update that moved only seats_taken: the revision is unchanged. */
    public static String seatsOnly(UUID id, long revision) {
        return envelope(row(id, revision, 2), row(id, revision, 3), "u", "false", COMMIT_MS);
    }

    public static String updatedWithoutBefore(UUID id, long afterRevision) {
        return envelope("null", row(id, afterRevision, 2), "u", "false", COMMIT_MS);
    }

    public static String deleted(UUID id, long revision) {
        return envelope(row(id, revision, 2), "null", "d", "false", COMMIT_MS);
    }

    /** The same record with the {"schema":..,"payload":..} wrapper of schemas-enabled converters. */
    public static String withSchemaWrapper(String envelopeJson) {
        return "{\"schema\":{\"type\":\"struct\",\"optional\":false,\"name\":\"otc.public.group_events.Envelope\",\"fields\":[]},"
                + "\"payload\":" + envelopeJson + "}";
    }

    /** The record with a custom commit time (latency tests). */
    public static String updatedAt(UUID id, long beforeRevision, long afterRevision, long commitMs) {
        return envelope(row(id, beforeRevision, 2), row(id, afterRevision, 2), "u", "false", commitMs);
    }
}
