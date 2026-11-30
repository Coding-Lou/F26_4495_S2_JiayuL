package com.jay.outdoor.activity.dto;

import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.entity.RegistrationStatus;

import java.time.Instant;
import java.util.UUID;

/**
 * One persisted registration of the caller with a few facts of its event. Built by a single join
 * query (constructor expression), so no entity is loaded and nothing is fetched per row.
 * {@code registeredAt} is the registration's {@code created_at}.
 */
public record MyEventRegistration(
        UUID registrationId,
        UUID eventId,
        String eventTitle,
        Instant eventStartsAt,
        Instant eventEndsAt,
        GroupEventStatus eventStatus,
        RegistrationStatus registrationStatus,
        Instant registeredAt
) {
}
