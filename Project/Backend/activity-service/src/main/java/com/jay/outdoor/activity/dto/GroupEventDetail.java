package com.jay.outdoor.activity.dto;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;

import java.time.Instant;
import java.util.UUID;

/** One event. Same fields as {@link GroupEventSummary}; no participant information, no organizer identity. */
public record GroupEventDetail(
        UUID id,
        UUID trailId,
        String title,
        String description,
        int capacity,
        int registeredCount,
        Instant startsAt,
        Instant endsAt,
        Instant registrationOpensAt,
        Instant registrationClosesAt,
        GroupEventStatus status,
        Instant createdAt
) {
    public static GroupEventDetail from(GroupEvent event) {
        return new GroupEventDetail(
                event.getId(),
                event.getTrailId(),
                event.getTitle(),
                event.getDescription(),
                event.getCapacity(),
                event.getSeatsTaken(),
                event.getStartsAt(),
                event.getEndsAt(),
                event.getRegistrationOpensAt(),
                event.getRegistrationClosesAt(),
                event.getStatus(),
                event.getCreatedAt());
    }
}
