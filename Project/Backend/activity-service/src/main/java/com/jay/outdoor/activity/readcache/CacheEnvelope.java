package com.jay.outdoor.activity.readcache;

import java.util.UUID;

/**
 * What is stored in L1 and L2: a typed, versioned wrapper around an immutable payload.
 *
 * @param schema          layout version of this envelope; an entry of another schema is a miss
 * @param resource        resource kind ({@code event_detail}); an entry of another kind is a miss
 * @param key             the resource id the entry was built for; a mismatch is a miss
 * @param revision        the database revision of the payload; {@code 0} for a negative entry
 * @param createdAtMillis when the entry was built from the origin (epoch ms)
 * @param negative        true when the origin said "no such event"; {@code payload} is then null
 * @param payload         the immutable projection, null for a negative entry
 */
public record CacheEnvelope(
        int schema,
        String resource,
        String key,
        long revision,
        long createdAtMillis,
        boolean negative,
        EventDetailStatic payload
) {
    public static final int SCHEMA = 1;
    public static final String EVENT_DETAIL = "event_detail";

    public static CacheEnvelope positive(UUID id, long revision, long nowMillis, EventDetailStatic payload) {
        return new CacheEnvelope(SCHEMA, EVENT_DETAIL, id.toString(), revision, nowMillis, false, payload);
    }

    /** The origin said the event does not exist. Revision 0 is below every real revision (they start at 1). */
    public static CacheEnvelope negative(UUID id, long nowMillis) {
        return new CacheEnvelope(SCHEMA, EVENT_DETAIL, id.toString(), 0, nowMillis, true, null);
    }
}
