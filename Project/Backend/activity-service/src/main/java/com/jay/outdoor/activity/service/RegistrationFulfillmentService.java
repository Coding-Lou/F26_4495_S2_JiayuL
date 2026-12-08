package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.events.DomainOutboxRecorder;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.entity.RegistrationFailureReason;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Fulfillment stage: turns an admission (a stream entry) into a Postgres registration, or into a
 * durable FAILED record. Postgres is authoritative here: the Redis admission only reserved a place
 * in the queue, and any state change between admission and fulfillment is caught by
 * {@code tryReserveSeat} and reported as an {@link EventRegistrationException}.
 *
 * <p>Both operations are idempotent per (event, participant), so a redelivered stream entry is
 * harmless.
 */
@Service
public class RegistrationFulfillmentService {

    public enum Fulfillment {
        /** A new CONFIRMED registration was committed. */
        CONFIRMED,
        /** An active registration already existed (duplicate or redelivered entry). */
        ALREADY_ACTIVE,
        /** The participant is no longer admitted (cancelled or compensated): nothing was written. */
        NOT_ADMITTED
    }

    public enum FailureRecord {
        /** A FAILED record was written (or refreshed). */
        RECORDED,
        /** There is no row to write (the event does not exist; the status endpoint answers 404). */
        NOT_APPLICABLE,
        /** An active registration exists: the entry is not a failure. */
        ALREADY_ACTIVE
    }

    private final EventRegistrationRepository eventRegistrationRepository;
    private final GroupEventRepository groupEventRepository;
    private final GroupEventSeatStore seatStore;
    private final TransactionTemplate transactionTemplate;
    private final Clock clock;
    private final DomainOutboxRecorder domainOutbox;

    public RegistrationFulfillmentService(EventRegistrationRepository eventRegistrationRepository,
                                          GroupEventRepository groupEventRepository,
                                          GroupEventSeatStore seatStore,
                                          PlatformTransactionManager transactionManager,
                                          Clock clock,
                                          DomainOutboxRecorder domainOutbox) {
        this.domainOutbox = domainOutbox;
        this.eventRegistrationRepository = eventRegistrationRepository;
        this.groupEventRepository = groupEventRepository;
        this.seatStore = seatStore;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.clock = clock;
    }

    /**
     * Writes the registration for one admission.
     *
     * @throws EventRegistrationException a permanent business rejection (cancelled, closed, not
     *                                    yet open, full)
     * @throws EventNotFoundException     the event does not exist
     * @throws RuntimeException           anything else is infrastructure and is retried by the caller
     */
    public Fulfillment fulfill(UUID eventId, String participantSubject) {
        Optional<EventRegistration> check = eventRegistrationRepository
                .findByEventIdAndParticipantSubjectAndStatusIn(
                        eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES);
        if (check.isPresent()) {
            return Fulfillment.ALREADY_ACTIVE;
        }

        // An entry whose participant is no longer admitted (cancelled, or already compensated)
        // must not create a registration: that would bypass admission control and leave the Redis
        // seat counter out of step with Postgres.
        if (!seatStore.isAdmitted(eventId, participantSubject)) {
            return Fulfillment.NOT_ADMITTED;
        }

        Instant now = clock.instant();
        Boolean confirmed;
        try {
            confirmed = transactionTemplate.execute(status -> {
                EventRegistration registration = new EventRegistration(participantSubject, eventId, now);
                registration = eventRegistrationRepository.saveAndFlush(registration);

                if (groupEventRepository.tryReserveSeat(eventId, now) == 1) {
                    registration.confirm(now);
                    // The domain event of this transition, committed or rolled back with it. Only this
                    // branch: a rollback, a duplicate or a participant that is not admitted never gets here.
                    domainOutbox.recordConfirmed(registration.getId(), eventId, participantSubject);
                    return true;
                }
                status.setRollbackOnly();
                return false;
            });
        } catch (DataIntegrityViolationException e) {
            // A concurrent fulfillment of the same participant won the unique index, or the event
            // does not exist (foreign key).
            boolean active = Boolean.TRUE.equals(transactionTemplate.execute(status ->
                    eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                            eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES).isPresent()));
            if (active) {
                return Fulfillment.ALREADY_ACTIVE;
            }
            groupEventRepository.findById(eventId).orElseThrow(EventNotFoundException::new);
            throw e;
        }

        if (Boolean.TRUE.equals(confirmed)) {
            return Fulfillment.CONFIRMED;
        }

        GroupEvent groupEvent = groupEventRepository.findById(eventId).orElseThrow(EventNotFoundException::new);
        if (groupEvent.getStatus() == GroupEventStatus.CANCELLED) {
            throw new EventRegistrationException(EventJoinReason.CANCELLED, "Event was cancelled");
        }
        if (groupEvent.getStatus() == GroupEventStatus.COMPLETED) {
            throw new EventRegistrationException(EventJoinReason.CLOSED, "Event has completed");
        }
        if (now.isBefore(groupEvent.getRegistrationOpensAt())) {
            throw new EventRegistrationException(EventJoinReason.NOT_OPEN, "Event not open for registration");
        }
        if (!now.isBefore(groupEvent.getRegistrationClosesAt())) {
            throw new EventRegistrationException(EventJoinReason.CLOSED, "Event has been closed for registration");
        }
        if (groupEvent.getSeatsTaken() < groupEvent.getCapacity()) {
            throw new EventRegistrationException(EventJoinReason.FULL, "Could not reserve a seat; please try again");
        }
        throw new EventRegistrationException(EventJoinReason.FULL, "Event is full");
    }

    /**
     * Durably records that the admission permanently failed. Idempotent: when the latest row of
     * this (event, participant) is already FAILED it is refreshed instead of duplicated, and when
     * an active registration exists nothing is written.
     */
    public FailureRecord recordFailure(UUID eventId, String participantSubject, RegistrationFailureReason reason) {
        if (reason == RegistrationFailureReason.EVENT_NOT_FOUND) {
            // event_registrations.event_id is a foreign key: there is nothing to attach a row to.
            return FailureRecord.NOT_APPLICABLE;
        }
        Instant now = clock.instant();
        try {
            return transactionTemplate.execute(status -> {
                if (eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                        eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES).isPresent()) {
                    return FailureRecord.ALREADY_ACTIVE;
                }
                Optional<EventRegistration> latest = eventRegistrationRepository
                        .findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc(
                                eventId, participantSubject);
                if (latest.isPresent() && latest.get().getStatus() == RegistrationStatus.FAILED) {
                    latest.get().failAgain(reason, now);
                } else {
                    eventRegistrationRepository.saveAndFlush(
                            EventRegistration.failed(participantSubject, eventId, reason, now));
                }
                return FailureRecord.RECORDED;
            });
        } catch (DataIntegrityViolationException e) {
            // The event vanished (foreign key): same as NOT_APPLICABLE.
            if (!groupEventRepository.existsById(eventId)) {
                return FailureRecord.NOT_APPLICABLE;
            }
            throw e;
        }
    }
}
