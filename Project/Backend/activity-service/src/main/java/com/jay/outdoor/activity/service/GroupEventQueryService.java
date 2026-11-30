package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.dto.GroupEventDetail;
import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.MyEventRegistration;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import org.springframework.data.domain.Page;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Clock;
import java.time.Instant;
import java.util.EnumSet;
import java.util.Set;
import java.util.UUID;

/**
 * The read path: event list, event detail and the caller's registrations. Read-only transactions,
 * database only (no Redis, no cache), DTOs only. The "now" of the scope filter is the injected clock.
 */
@Service
public class GroupEventQueryService {

    private final GroupEventRepository events;
    private final EventRegistrationRepository registrations;
    private final Clock clock;

    public GroupEventQueryService(
            GroupEventRepository events,
            EventRegistrationRepository registrations,
            Clock clock
    ) {
        this.events = events;
        this.registrations = registrations;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public PageResponse<GroupEventSummary> list(ReadQueries.EventList query) {
        Instant now = clock.instant();
        Set<GroupEventStatus> statuses = query.status() == null
                ? EnumSet.allOf(GroupEventStatus.class)
                : EnumSet.of(query.status());

        Page<GroupEvent> page = switch (query.scope()) {
            case UPCOMING -> events.findUpcoming(now, statuses, query.pageable());
            case PAST -> events.findPast(now, statuses, query.pageable());
            case ALL -> events.findEvery(statuses, query.pageable());
        };
        return PageResponse.of(page, page.getContent().stream().map(GroupEventSummary::from).toList());
    }

    @Transactional(readOnly = true)
    public GroupEventDetail get(UUID eventId) {
        return events.findById(eventId)
                .map(GroupEventDetail::from)
                .orElseThrow(EventNotFoundException::new);
    }

    /** Only the caller's own rows: the subject is the token's, never a request parameter. */
    @Transactional(readOnly = true)
    public PageResponse<MyEventRegistration> myRegistrations(String subject, ReadQueries.RegistrationList query) {
        if (subject == null || subject.isBlank()) {
            throw new EventRegistrationValidationException("participantSubject", "Participant subject is required");
        }
        Instant now = clock.instant();
        Page<MyEventRegistration> page = switch (query.scope()) {
            case UPCOMING -> registrations.findMineUpcoming(subject, now, query.pageable());
            case PAST -> registrations.findMinePast(subject, now, query.pageable());
            case ALL -> registrations.findMineEvery(subject, query.pageable());
        };
        return PageResponse.of(page, page.getContent());
    }
}
