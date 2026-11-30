package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.util.UUID;

/**
 * Administrative event changes. The only one is cancelling an event; authorisation (the admin role)
 * is enforced by the security filter chain, not here.
 */
@Service
public class GroupEventAdminService {

    private static final Logger log = LoggerFactory.getLogger(GroupEventAdminService.class);

    private final GroupEventRepository repository;
    private final GroupEventService groupEventService;
    private final Clock clock;
    private final TransactionTemplate transactionTemplate;
    private final MeterRegistry meterRegistry;

    public GroupEventAdminService(
            GroupEventRepository repository,
            GroupEventService groupEventService,
            Clock clock,
            PlatformTransactionManager transactionManager,
            MeterRegistry meterRegistry
    ) {
        this.repository = repository;
        this.groupEventService = groupEventService;
        this.clock = clock;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.meterRegistry = meterRegistry;
    }

    /**
     * Cancels an event: status {@code CANCELLED} in Postgres, then, after the commit, the Redis
     * admission meta is rewritten so new joins are refused at admission ({@code 409 CANCELLED}).
     * Idempotent: an already cancelled event is a success (and its meta is rewritten again, which
     * repairs an earlier failed synchronisation).
     *
     * <p>Existing registrations are not touched: no row is cancelled, no seat is released, no
     * counter or admitted set changes. A {@code CONFIRMED} participant keeps the row and sees the
     * event as {@code CANCELLED}. Admissions still queued are refused at fulfillment (FAILED /
     * CANCELLED) as before.
     *
     * @throws EventNotFoundException      when the event does not exist
     * @throws EventRegistrationException  {@code CLOSED} when the event is completed
     */
    public void cancel(UUID eventId) {
        if (eventId == null) {
            throw new EventRegistrationValidationException("eventId", "Event id is null");
        }

        boolean cancelledNow = Boolean.TRUE.equals(transactionTemplate.execute(status -> {
            if (repository.tryCancelEvent(eventId, clock.instant()) == 1) {
                return true;
            }
            // Not updated: missing, already cancelled, or completed. Read after the update attempt.
            GroupEvent event = repository.findById(eventId).orElseThrow(EventNotFoundException::new);
            if (event.getStatus() == GroupEventStatus.COMPLETED) {
                throw new EventRegistrationException(EventJoinReason.CLOSED, "Event is completed");
            }
            return false;
        }));

        meterRegistry.counter("groupevent.admin.cancel",
                "result", cancelledNow ? "cancelled" : "already_cancelled").increment();

        // After the commit. A Redis failure must not hide the committed cancel: a retry of this
        // (idempotent) call repairs the meta, and until then joins admitted in the meantime are
        // refused at fulfillment (the consumer also refreshes the meta on a CANCELLED failure).
        try {
            groupEventService.syncAdmissionMeta(eventId);
        } catch (DataAccessException e) {
            meterRegistry.counter("groupevent.admission.meta.sync.failed").increment();
            log.warn("Event {} was cancelled but its admission meta could not be synchronised (cause: {})",
                    eventId, e.getClass().getSimpleName());
        }
    }
}
