package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.dto.GroupEventDetail;
import com.jay.outdoor.activity.entity.GroupEventStatus;

import java.time.Instant;
import java.util.UUID;

/**
 * The cacheable part of an event detail: everything {@link GroupEventDetail} shows except
 * {@code registeredCount}, which changes on every registration and is cached separately (and
 * only briefly) by {@link SeatCountCache}. An immutable record: no JPA entity, no lazy proxy, no
 * organizer identity, no participant information.
 *
 * <p>Its {@code revision} (the database column maintained by trigger) covers exactly these
 * fields plus the organizer and trail columns; see migration V4.
 */
public record EventDetailStatic(
        UUID id,
        UUID trailId,
        String title,
        String description,
        int capacity,
        Instant startsAt,
        Instant endsAt,
        Instant registrationOpensAt,
        Instant registrationClosesAt,
        GroupEventStatus status,
        Instant createdAt
) {
    public GroupEventDetail toDetail(int registeredCount) {
        return new GroupEventDetail(id, trailId, title, description, capacity, registeredCount,
                startsAt, endsAt, registrationOpensAt, registrationClosesAt, status, createdAt);
    }
}
