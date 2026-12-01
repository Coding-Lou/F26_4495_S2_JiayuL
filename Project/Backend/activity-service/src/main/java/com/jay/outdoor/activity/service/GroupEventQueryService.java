package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.dto.GroupEventDetail;
import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.MyEventRegistration;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.readcache.EventDetailCache;
import com.jay.outdoor.activity.readcache.EventDetailStatic;
import com.jay.outdoor.activity.readcache.EventListCache;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import com.jay.outdoor.activity.readcache.SeatCountCache;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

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
    private final EventDetailCache detailCache;
    private final SeatCountCache seatCache;
    private final EventListCache listCache;
    private final boolean cacheEnabled;
    private final TransactionTemplate readOnlyTx;

    /** Database only (no read cache). */
    public GroupEventQueryService(
            GroupEventRepository events,
            EventRegistrationRepository registrations,
            Clock clock
    ) {
        this.events = events;
        this.registrations = registrations;
        this.clock = clock;
        this.detailCache = null;
        this.seatCache = null;
        this.listCache = null;
        this.cacheEnabled = false;
        this.readOnlyTx = null;
    }

    @Autowired
    public GroupEventQueryService(
            GroupEventRepository events,
            EventRegistrationRepository registrations,
            Clock clock,
            EventDetailCache detailCache,
            SeatCountCache seatCache,
            EventListCache listCache,
            ReadCacheProperties cacheProperties,
            PlatformTransactionManager transactionManager
    ) {
        this.events = events;
        this.registrations = registrations;
        this.clock = clock;
        this.detailCache = detailCache;
        this.seatCache = seatCache;
        this.listCache = listCache;
        this.cacheEnabled = cacheProperties.enabled();
        this.readOnlyTx = new TransactionTemplate(transactionManager);
        this.readOnlyTx.setReadOnly(true);
    }

    /** The event list. With the read cache on, identical queries share one short-lived L1 page (see EventListCache). */
    public PageResponse<GroupEventSummary> list(ReadQueries.EventList query) {
        if (cacheEnabled) {
            return listCache.get(query, () -> listInReadTransaction(query));
        }
        return listInReadTransaction(query);
    }

    private PageResponse<GroupEventSummary> listInReadTransaction(ReadQueries.EventList query) {
        return readOnlyTx == null ? listFromDatabase(query) : readOnlyTx.execute(status -> listFromDatabase(query));
    }

    /** The page query and its count query, no cache. */
    PageResponse<GroupEventSummary> listFromDatabase(ReadQueries.EventList query) {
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

    /**
     * One event. With the read cache on, the metadata comes from the four-layer path
     * (L0, Caffeine, Redis, PostgreSQL) and {@code registeredCount} from the short-lived seat cache;
     * the response shape is unchanged. This method opens no database transaction by itself: a
     * cache hit touches no connection. With the cache off it reads PostgreSQL as before.
     */
    public GroupEventDetail get(UUID eventId) {
        if (!cacheEnabled) {
            return events.findById(eventId)
                    .map(GroupEventDetail::from)
                    .orElseThrow(EventNotFoundException::new);
        }
        EventDetailStatic metadata = detailCache.get(eventId).orElseThrow(EventNotFoundException::new);
        int registered = seatCache.get(eventId).orElseThrow(EventNotFoundException::new);
        return metadata.toDetail(registered);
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
