package com.jay.outdoor.activity.cdc;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * Parses the JSON value of a Debezium change record of {@code group_events} (docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md
 * section 4.3). Pure: no I/O, no clock, no Spring.
 *
 * <p>Accepted shapes: the bare envelope {@code {"before":..,"after":..,"source":..,"op":..,"ts_ms":..}}
 * (schemas disabled, the configured shape) and, tolerated, the same envelope under {@code "payload"}
 * next to {@code "schema"}. Numbers may arrive as JSON numbers or as strings (decimal handling and
 * converters differ); a revision is a BIGINT and is compared as a {@code long}.
 *
 * <p>Failure model: a null value is a {@link ParsedRecord.Tombstone}. Anything that cannot be
 * understood (malformed JSON, no id, an unknown operation, a missing revision where one is required)
 * throws {@link InvalidChangeRecordException}, which the consumer treats as non-retryable. The
 * record body never appears in an exception message.
 */
public final class DebeziumChangeParser {

    private final JsonMapper mapper = JsonMapper.builder().build();

    public ParsedRecord parse(byte[] value) {
        if (value == null) {
            return ParsedRecord.Tombstone.INSTANCE;
        }
        return parse(new String(value, StandardCharsets.UTF_8));
    }

    public ParsedRecord parse(String json) {
        if (json == null) {
            return ParsedRecord.Tombstone.INSTANCE;
        }
        JsonNode root;
        try {
            root = mapper.readTree(json);
        } catch (RuntimeException e) {
            throw new InvalidChangeRecordException("The change record is not valid JSON", e);
        }
        if (root == null || !root.isObject()) {
            throw new InvalidChangeRecordException("The change record is not a JSON object");
        }
        JsonNode envelope = root.get("payload") != null && root.get("payload").isObject() ? root.get("payload") : root;

        ChangeEvent.Op op = ChangeEvent.Op.fromCode(text(envelope.get("op")));
        if (op == null) {
            throw new InvalidChangeRecordException("The change record has no supported operation");
        }
        JsonNode before = objectOrNull(envelope.get("before"));
        JsonNode after = objectOrNull(envelope.get("after"));
        JsonNode row = op == ChangeEvent.Op.DELETE ? before : after;
        if (row == null) {
            throw new InvalidChangeRecordException("The change record has no row for operation " + op.code());
        }
        UUID id = id(row.get("id"));

        Long beforeRevision = revisionOrNull(before);
        Long afterRevision = revisionOrNull(after);
        switch (op) {
            case CREATE, READ, UPDATE -> {
                if (afterRevision == null) {
                    throw new InvalidChangeRecordException("The change record has no revision after the change");
                }
            }
            case DELETE -> {
                if (beforeRevision == null) {
                    // Without the old revision the deletion protocol (before.revision + 1) cannot be applied:
                    // guessing a revision could leave a stale entry readable, so the record is parked.
                    throw new InvalidChangeRecordException("The delete record has no old revision");
                }
            }
        }

        JsonNode source = envelope.get("source");
        Long sourceTsMs = source != null && source.isObject() ? longOrNull(source.get("ts_ms"), "source.ts_ms") : null;
        Long tsMs = longOrNull(envelope.get("ts_ms"), "ts_ms");
        boolean snapshot = op == ChangeEvent.Op.READ || snapshotFlag(source);
        return new ChangeEvent(op, id, beforeRevision, afterRevision, sourceTsMs, tsMs, snapshot);
    }

    private static boolean snapshotFlag(JsonNode source) {
        if (source == null || !source.isObject()) {
            return false;
        }
        JsonNode flag = source.get("snapshot");
        if (flag == null || flag.isNull()) {
            return false;
        }
        if (flag.isBoolean()) {
            return flag.booleanValue();
        }
        String text = text(flag);
        return text != null && !text.equalsIgnoreCase("false");
    }

    private static JsonNode objectOrNull(JsonNode node) {
        return node != null && node.isObject() ? node : null;
    }

    private static String text(JsonNode node) {
        return node != null && node.isString() ? node.stringValue() : null;
    }

    private static UUID id(JsonNode node) {
        String text = text(node);
        if (text == null || text.isBlank()) {
            throw new InvalidChangeRecordException("The change record has no id");
        }
        try {
            return UUID.fromString(text);
        } catch (IllegalArgumentException e) {
            throw new InvalidChangeRecordException("The change record id is not a UUID");
        }
    }

    private static Long revisionOrNull(JsonNode row) {
        if (row == null) {
            return null;
        }
        Long revision = longOrNull(row.get("revision"), "revision");
        if (revision != null && revision < 0) {
            throw new InvalidChangeRecordException("The revision is negative");
        }
        return revision;
    }

    /** A JSON integer or a string holding one; absent or null gives null; anything else is invalid. */
    private static Long longOrNull(JsonNode node, String field) {
        if (node == null || node.isNull() || node.isMissingNode()) {
            return null;
        }
        if (node.isIntegralNumber() && node.canConvertToLong()) {
            return node.longValue();
        }
        if (node.isString()) {
            try {
                return Long.parseLong(node.stringValue().trim());
            } catch (NumberFormatException e) {
                throw new InvalidChangeRecordException("The field " + field + " is not an integer");
            }
        }
        throw new InvalidChangeRecordException("The field " + field + " is not an integer");
    }
}
