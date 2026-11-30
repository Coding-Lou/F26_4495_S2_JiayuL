package com.jay.outdoor.activity.dto;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;

import java.time.Instant;
import java.util.UUID;

/**
 * One event in a list. {@code registeredCount} is the persisted {@code seats_taken}. Carries no
 * participant information and no organizer identity.
 */
public record GroupEventSummary(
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
    public static GroupEventSummary from(GroupEvent event) {
        return new GroupEventSummary(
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
