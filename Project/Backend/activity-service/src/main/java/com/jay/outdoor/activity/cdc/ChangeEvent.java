package com.jay.outdoor.activity.cdc;

import java.util.OptionalLong;
import java.util.UUID;

/**
 * The part of a Debezium change record of {@code group_events} that the cache needs.
 *
 * @param op             {@code c}, {@code r}, {@code u} or {@code d}
 * @param id             the group event id (primary key)
 * @param beforeRevision revision of the old row; null when the record has no usable old row
 *                       (create, snapshot read, or an update without REPLICA IDENTITY FULL)
 * @param afterRevision  revision of the new row; null for a delete
 * @param sourceTsMs     {@code source.ts_ms}: the time the change was committed in PostgreSQL as seen
 *                       by the connector, epoch milliseconds. It is a wall-clock reading of the
 *                       database/connector side and is subject to clock skew against the application
 *                       host, so a derived latency can be slightly negative or too large; null when absent
 * @param tsMs           {@code ts_ms}: when the connector processed the record, epoch milliseconds; null when absent
 * @param snapshot       the record comes from an initial or incremental snapshot, not from the WAL stream
 */
public record ChangeEvent(Op op, UUID id, Long beforeRevision, Long afterRevision,
                          Long sourceTsMs, Long tsMs, boolean snapshot) implements ParsedRecord {

    public enum Op {
        CREATE("c"), READ("r"), UPDATE("u"), DELETE("d");

        private final String code;

        Op(String code) {
            this.code = code;
        }

        /** The Debezium operation code; also the bounded {@code op} label of the metrics. */
        public String code() {
            return code;
        }

        static Op fromCode(String code) {
            for (Op op : values()) {
                if (op.code.equals(code)) {
                    return op;
                }
            }
            return null;
        }
    }

    /**
     * The revision the cache must be invalidated to, or empty when the change is irrelevant to the cache.
     * <ul>
     *   <li>create / read / update with an advanced revision (or no old row): the new revision;</li>
     *   <li>update with an unchanged revision (for example only {@code seats_taken} moved): irrelevant;</li>
     *   <li>delete: the old revision plus one, the deletion protocol: it removes the entry and makes a
     *       rebuild still in flight for the old revision be rejected, while the fence never decreases.</li>
     * </ul>
     * An update whose revision DECREASED cannot come from the revision trigger; it is applied like an
     * advance (the fence ignores a lower value) rather than hidden as irrelevant.
     */
    public OptionalLong invalidationRevision() {
        return switch (op) {
            case CREATE, READ -> OptionalLong.of(afterRevision);
            case UPDATE -> beforeRevision != null && beforeRevision.equals(afterRevision)
                    ? OptionalLong.empty() : OptionalLong.of(afterRevision);
            case DELETE -> OptionalLong.of(Math.addExact(beforeRevision, 1L));
        };
    }
}
