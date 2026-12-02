package com.jay.outdoor.activity.cdc;

/** What one Kafka record of the CDC topic means to the cache consumer. */
public sealed interface ParsedRecord permits ParsedRecord.Tombstone, ChangeEvent {

    /** A null-valued record (Kafka's delete marker after a Debezium delete): nothing to apply. */
    record Tombstone() implements ParsedRecord {
        public static final Tombstone INSTANCE = new Tombstone();
    }
}
