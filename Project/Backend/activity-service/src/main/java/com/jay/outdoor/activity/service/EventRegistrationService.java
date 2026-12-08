package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.dto.MyRegistrationStatusResponse;
import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.events.DomainOutboxRecorder;
import com.jay.outdoor.activity.redis.AdmissionResult;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

@Service
public class EventRegistrationService {
    private static final Logger log = LoggerFactory.getLogger(EventRegistrationService.class);

    private final EventRegistrationRepository eventRegistrationRepository;
    private final Clock clock;
    private final GroupEventRepository groupEventRepository;
    private final TransactionTemplate transactionTemplate;
    private final GroupEventSeatStore groupEventSeatStore;
    private final Counter redisReleaseFailed;
    private final Meters admissionOutcomes;
    private final Meters compensation;
    private final Timer admissionTimer;
    private final DomainOutboxRecorder domainOutbox;

    /** Without domain events (the behaviour before the domain outbox existed). */
    public EventRegistrationService(EventRegistrationRepository eventRegistrationRepository,
                                    Clock clock,
                                    GroupEventRepository groupEventRepository,
                                    PlatformTransactionManager transactionManager,
                                    GroupEventSeatStore groupEventSeatStore,
                                    MeterRegistry meterRegistry) {
        this(eventRegistrationRepository, clock, groupEventRepository, transactionManager, groupEventSeatStore,
                meterRegistry, DomainOutboxRecorder.disabled());
    }

    @Autowired
    public EventRegistrationService(EventRegistrationRepository eventRegistrationRepository,
                                    Clock clock,
                                    GroupEventRepository groupEventRepository,
                                    PlatformTransactionManager transactionManager,
                                    GroupEventSeatStore groupEventSeatStore,
                                    MeterRegistry meterRegistry,
                                    DomainOutboxRecorder domainOutbox) {
        this.domainOutbox = domainOutbox;
        this.eventRegistrationRepository = eventRegistrationRepository;
        this.clock = clock;
        this.groupEventRepository = groupEventRepository;
        this.transactionTemplate = new TransactionTemplate(transactionManager);
        this.groupEventSeatStore = groupEventSeatStore;
        this.redisReleaseFailed = meterRegistry.counter("groupevent.redis.release.failed");
        this.admissionOutcomes = new Meters(meterRegistry, "groupevent.admission", "outcome");
        this.admissionTimer = Timer.builder("groupevent.admission")
                .description("Duration of the Redis admission call, including a lazy event-meta load")
                .publishPercentileHistogram()
                .register(meterRegistry);
        this.compensation = new Meters(meterRegistry, "groupevent.compensation", "result", "path");
    }

    /** Low-cardinality counters tagged only with fixed outcome words (never ids or subjects). */
    private record Meters(MeterRegistry registry, String name, String... tagNames) {
        Counter counter(String... tagValues) {
            String[] tags = new String[tagNames.length * 2];
            for (int i = 0; i < tagNames.length; i++) {
                tags[i * 2] = tagNames[i];
                tags[i * 2 + 1] = tagValues[i];
            }
            return registry.counter(name, tags);
        }
    }

    /**
     * Admits the caller into the processing queue. Eligibility (status, registration window), seats
     * and duplicates are decided atomically in Redis; a rejected admission changes no state. The
     * registration itself is written later by the stream consumer (fulfillment stage).
     *
     * <p>Duplicate before eligibility: a caller who is already admitted gets the idempotent answer
     * (their current state) even if the event was cancelled or closed in the meantime; the
     * fulfillment stage resolves that admission and the status endpoint reports it.
     */
    public MyRegistrationStatusResponse join(UUID eventId, String participantSubject) {
        if (eventId == null) {
            throw new EventRegistrationValidationException("eventId", "Event id is null");
        }

        if (participantSubject == null || participantSubject.isBlank()) {
            throw new EventRegistrationValidationException("participantSubject", "Participant subject is required");
        }

        Timer.Sample admissionSample = Timer.start();
        AdmissionResult admissionResult;
        try {
            admissionResult = admit(eventId, participantSubject);
        } finally {
            admissionSample.stop(admissionTimer);
        }
        recordAdmission(admissionResult);

        return switch (admissionResult) {
            case NOT_READY -> {
                if (!groupEventRepository.existsById(eventId)) {
                    throw new EventNotFoundException();
                }
                throw new SeatCounterNotReadyException(eventId);
            }
            // The meta was loaded and is still missing: Redis lost it again between the two calls.
            case META_MISSING -> throw new SeatCounterNotReadyException(eventId);
            case FULL -> throw new EventRegistrationException(EventJoinReason.FULL, "Event is full");
            case NOT_OPEN -> throw new EventRegistrationException(
                    EventJoinReason.NOT_OPEN, "Event not open for registration");
            case CLOSED -> throw new EventRegistrationException(
                    EventJoinReason.CLOSED, "Event has been closed for registration");
            case CANCELLED -> throw new EventRegistrationException(
                    EventJoinReason.CANCELLED, "Event was cancelled");
            case DUPLICATE -> {
                Optional<EventRegistration> check = eventRegistrationRepository
                        .findByEventIdAndParticipantSubjectAndStatusIn(
                                eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES);
                if (check.isPresent()) {
                    yield MyRegistrationStatusResponse.fromRegistration(check.get());
                }
                yield MyRegistrationStatusResponse.queued();
            }
            case ADMITTED -> MyRegistrationStatusResponse.queued();
        };
    }

    /**
     * The admission command, with a lazy load of the event meta when Redis does not hold it (an
     * event created before the meta existed, or Redis data loss). The meta is derived from
     * Postgres, so loading it is safe; an unknown event is a 404.
     */
    private AdmissionResult admit(UUID eventId, String participantSubject) {
        try {
            AdmissionResult result = groupEventSeatStore.admit(eventId, participantSubject);
            if (result == AdmissionResult.META_MISSING) {
                GroupEvent event = groupEventRepository.findById(eventId)
                        .orElseThrow(EventNotFoundException::new);
                groupEventSeatStore.loadEventMetaIfAbsent(event);
                result = groupEventSeatStore.admit(eventId, participantSubject);
            }
            return result;
        } catch (RedisConnectionFailureException | QueryTimeoutException e) {
            // A timeout or a lost connection does not prove the command did not execute.
            admissionOutcomes.counter("unavailable").increment();
            throw new RedisAdmissionUnavailableException(eventId, e);
        }
    }

    private void recordAdmission(AdmissionResult result) {
        admissionOutcomes.counter(result.name().toLowerCase(java.util.Locale.ROOT)).increment();
    }

    private void releaseRedisSeat(UUID eventId, String participantSubject) {
        try {
            if (groupEventSeatStore.release(eventId, participantSubject)) {
                compensation.counter("applied", "cancel").increment();
            } else {
                compensation.counter("skipped", "cancel").increment();
                redisReleaseFailed.increment();
                log.error("Redis seat release removed no user for event {} and subject fingerprint {}",
                        eventId, SubjectFingerprint.of(participantSubject));
            }
        } catch (RuntimeException e) {
            redisReleaseFailed.increment();
            log.error("Redis seat release failed for event {} and subject fingerprint {} (cause: {})",
                    eventId, SubjectFingerprint.of(participantSubject), e.getClass().getSimpleName());
        }
    }

    public boolean cancel(UUID eventId, String participantSubject) {
        if (eventId == null) {
            throw new EventRegistrationValidationException("eventId", "Event id is null");
        }
        if (participantSubject == null || participantSubject.isBlank()) {
            throw new EventRegistrationValidationException("participantSubject", "Participant subject is required");
        }

        Boolean result = transactionTemplate.execute(status -> {
            groupEventRepository.findById(eventId).orElseThrow(EventNotFoundException::new);
            Instant now = clock.instant();
            // Only for the domain event: the row is locked so the id read here is the row cancelled below.
            Optional<UUID> confirmedId = domainOutbox.isEnabled()
                    ? eventRegistrationRepository.lockConfirmedRegistrationId(eventId, participantSubject)
                    : Optional.empty();
            int cancelled = eventRegistrationRepository.tryCancelRegistration(eventId, participantSubject, now);
            if (cancelled == 0) {
                return false;
            }
            if (cancelled != 1 || groupEventRepository.tryReleaseSeat(eventId, now) != 1) {
                throw new IllegalStateException("Cancelled registration could not release its seat");
            }
            if (domainOutbox.isEnabled()) {
                domainOutbox.recordCancelled(confirmedId.orElseThrow(() ->
                        new IllegalStateException("Cancelled registration id could not be read")), eventId, participantSubject);
            }
            return true;
        });

        if (Boolean.TRUE.equals(result)) {
            releaseRedisSeat(eventId, participantSubject);
        }

        return Boolean.TRUE.equals(result);
    }

    public MyRegistrationStatusResponse getMyRegistrationStatus(UUID eventId, String participantSubject) {
        if (eventId == null) {
            throw new EventRegistrationValidationException("eventId", "Event id is null");
        }
        if (participantSubject == null || participantSubject.isBlank()) {
            throw new EventRegistrationValidationException("participantSubject", "Participant subject is required");
        }
        if (!groupEventRepository.existsById(eventId)) {
            throw new EventNotFoundException();
        }

        Optional<EventRegistration> registration = eventRegistrationRepository
                .findByEventIdAndParticipantSubjectAndStatusIn(
                        eventId, participantSubject, RegistrationStatus.ACTIVE_STATUSES);
        if (registration.isPresent()) {
            return MyRegistrationStatusResponse.fromRegistration(registration.get());
        }

        try {
            if (groupEventSeatStore.isAdmitted(eventId, participantSubject)) {
                return MyRegistrationStatusResponse.queued();
            }
        } catch (RedisConnectionFailureException | QueryTimeoutException e) {
            throw RedisAdmissionUnavailableException.forRead(eventId, e);
        }

        // Not active, not admitted: report a terminal failure only when the latest attempt failed.
        Optional<EventRegistration> latest = eventRegistrationRepository
                .findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc(
                        eventId, participantSubject);
        if (latest != null && latest.isPresent() && latest.get().getStatus() == RegistrationStatus.FAILED) {
            return MyRegistrationStatusResponse.failed(latest.get().getFailureReason());
        }

        return MyRegistrationStatusResponse.notRegistered();
    }


}
