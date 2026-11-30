package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.entity.RegistrationFailureReason;
import com.jay.outdoor.activity.perflab.ConsumerFaultGate;
import com.jay.outdoor.activity.perflab.ConsumerFaultMode;
import com.jay.outdoor.activity.service.EventNotFoundException;
import com.jay.outdoor.activity.service.EventRegistrationException;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService.FailureRecord;
import com.jay.outdoor.activity.service.RegistrationFulfillmentService.Fulfillment;
import com.jay.outdoor.activity.service.SubjectFingerprint;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.annotation.PostConstruct;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.RedisSystemException;
import org.springframework.data.redis.connection.RedisStreamCommands.XAddOptions;
import org.springframework.data.redis.connection.RedisStreamCommands.XClaimOptions;
import org.springframework.data.redis.connection.stream.Consumer;
import org.springframework.data.redis.connection.stream.MapRecord;
import org.springframework.data.redis.connection.stream.PendingMessage;
import org.springframework.data.redis.connection.stream.PendingMessages;
import org.springframework.data.redis.connection.stream.PendingMessagesSummary;
import org.springframework.data.redis.connection.stream.ReadOffset;
import org.springframework.data.redis.connection.stream.RecordId;
import org.springframework.data.redis.connection.stream.StreamOffset;
import org.springframework.data.redis.connection.stream.StreamReadOptions;
import org.springframework.data.redis.connection.stream.StreamRecords;
import org.springframework.data.redis.core.StreamOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Reads admissions from the Redis stream and fulfils them in Postgres.
 *
 * <p>One poll ({@link #pollOnce()}) does two things:
 * <ol>
 *   <li>recovers pending entries: entries delivered earlier but never acknowledged (a crashed or
 *       restarted consumer, a lost read response, a transient failure) are claimed once they have
 *       been idle for {@code minIdle * deliveryCount} and processed again;</li>
 *   <li>reads new entries.</li>
 * </ol>
 * Every entry is handled independently and ends in exactly one of: committed and acknowledged;
 * permanently failed (FAILED row, Redis compensation and acknowledgement in one atomic step);
 * dead-lettered after {@code maxAttempts}; or left pending to be retried. An entry is never
 * acknowledged before its durable side effect.
 */
@Component
public class GroupEventRegistrationConsumer {

    private static final Logger log = LoggerFactory.getLogger(GroupEventRegistrationConsumer.class);
    static final String GROUP = "group-event-registration";
    private final String consumerName = "activity-" + UUID.randomUUID();

    @Value("${activity.registration.poller.enabled}")
    private boolean pollerEnabled;

    private final StringRedisTemplate redisTemplate;
    private final RegistrationFulfillmentService fulfillment;
    private final GroupEventSeatStore seatStore;
    private final GroupEventService groupEventService;
    private final RegistrationConsumerProperties properties;
    private final MeterRegistry meters;
    private final Clock clock;
    private final AtomicLong pendingEntries = new AtomicLong();
    private final Timer latency;
    private final Counter retries;
    private final Counter deadLettered;
    private final Counter reclaimed;
    /** Present only when the Performance Lab fault switch is enabled; null otherwise. */
    private ConsumerFaultGate faultGate;

    public GroupEventRegistrationConsumer(StringRedisTemplate redisTemplate,
                                          RegistrationFulfillmentService fulfillment,
                                          GroupEventSeatStore seatStore,
                                          GroupEventService groupEventService,
                                          RegistrationConsumerProperties properties,
                                          MeterRegistry meters,
                                          Clock clock) {
        this.redisTemplate = redisTemplate;
        this.fulfillment = fulfillment;
        this.seatStore = seatStore;
        this.groupEventService = groupEventService;
        this.properties = properties;
        this.meters = meters;
        this.clock = clock;
        this.latency = Timer.builder("groupevent.registration.latency")
                .description("Time from admission (stream entry) to a committed registration")
                .publishPercentileHistogram()
                .register(meters);
        this.retries = meters.counter("groupevent.fulfillment.retries");
        this.deadLettered = meters.counter("groupevent.fulfillment.dead_lettered");
        this.reclaimed = Counter.builder("groupevent.fulfillment.reclaimed")
                .description("Pending entries claimed by the XCLAIM recovery path (not first deliveries)")
                .register(meters);
        meters.gauge("groupevent.stream.pending", pendingEntries);
    }

    /** Test-only: set when the Performance Lab fault switch bean exists (activity.perf-lab.enabled). */
    @Autowired(required = false)
    void setFaultGate(ConsumerFaultGate faultGate) {
        this.faultGate = faultGate;
    }

    @PostConstruct
    void initialize() {
        log.info("Group event registration poller enabled: {}", pollerEnabled);
        ensureGroup();
    }

    void ensureGroup() {
        String key = seatStore.streamKey();
        try {
            redisTemplate.opsForStream().createGroup(key, ReadOffset.from("0"), GROUP);
        } catch (RedisSystemException e) {
            if (!hasRedisErrorCode(e, "BUSYGROUP")) {
                throw e;
            }
        }
    }

    void pollOnce() {
        ConsumerFaultMode fault = faultGate == null ? ConsumerFaultMode.NONE : faultGate.mode();
        if (fault == ConsumerFaultMode.PAUSED_BEFORE_READ) {
            return;
        }
        boolean readOnly = fault == ConsumerFaultMode.STOP_AFTER_READ;
        try {
            cycle(readOnly);
        } catch (RedisSystemException e) {
            if (!hasRedisErrorCode(e, "NOGROUP")) {
                throw e;
            }
            ensureGroup();
            cycle(readOnly);
        }
    }

    private void cycle(boolean readOnly) {
        if (readOnly) {
            // Lab fault: read (the entries become pending, delivery count 1) but never process or acknowledge.
            readNew(false);
            PendingMessagesSummary summary = redisTemplate.opsForStream().pending(seatStore.streamKey(), GROUP);
            pendingEntries.set(summary == null ? 0 : summary.getTotalPendingMessages());
            return;
        }
        recoverPending();
        readNew(true);
    }

    // ---- reading ------------------------------------------------------------------------------

    private void readNew(boolean process) {
        List<MapRecord<String, String, String>> records = redisTemplate.<String, String>opsForStream().read(
                Consumer.from(GROUP, consumerName),
                StreamReadOptions.empty().count(properties.getBatchSize()),
                StreamOffset.create(seatStore.streamKey(), ReadOffset.lastConsumed()));
        if (records == null || !process) {
            return;
        }
        for (var record : records) {
            handle(record, 1);
        }
    }

    /**
     * Reclaims pending entries (any consumer, including this one) that have been idle long enough.
     * The idle requirement grows with the delivery count, which spaces retries out (linear backoff
     * without busy loops) and is capped at {@code maxAttempts} times {@code minIdle}.
     */
    private void recoverPending() {
        StreamOperations<String, String, String> ops = redisTemplate.opsForStream();
        String key = seatStore.streamKey();
        PendingMessagesSummary summary = ops.pending(key, GROUP);
        long total = summary == null ? 0 : summary.getTotalPendingMessages();
        pendingEntries.set(total);
        if (total == 0) {
            return;
        }

        PendingMessages pending = ops.pending(key, GROUP, Range.unbounded(), properties.getPendingScanSize());
        Map<String, Long> deliveries = new LinkedHashMap<>();
        List<RecordId> ids = new ArrayList<>();
        for (PendingMessage message : pending) {
            long count = Math.max(1, message.getTotalDeliveryCount());
            long factor = Math.min(count, Math.max(1, properties.getMaxAttempts()));
            Duration required = properties.getMinIdle().multipliedBy(factor);
            if (message.getElapsedTimeSinceLastDelivery().compareTo(required) >= 0) {
                ids.add(message.getId());
                deliveries.put(message.getId().getValue(), count + 1);
                if (ids.size() >= properties.getBatchSize()) {
                    break;
                }
            }
        }
        if (ids.isEmpty()) {
            return;
        }

        // XCLAIM re-checks the idle time atomically, so an entry another consumer touched in the
        // meantime is not stolen.
        List<MapRecord<String, String, String>> claimed = ops.claim(key, GROUP, consumerName,
                XClaimOptions.minIdle(properties.getMinIdle()).ids(ids.toArray(RecordId[]::new)));
        if (claimed == null) {
            return;
        }
        reclaimed.increment(claimed.size());
        for (var record : claimed) {
            handle(record, deliveries.getOrDefault(record.getId().getValue(), 2L));
        }
    }

    // ---- per entry ----------------------------------------------------------------------------

    private void handle(MapRecord<String, String, String> record, long delivery) {
        String entryId = record.getId().getValue();
        Map<String, String> fields = record.getValue();
        UUID eventId;
        String subject;
        try {
            eventId = UUID.fromString(fields.get("eventId"));
            subject = fields.get("participantSubject");
            if (subject == null || subject.isBlank()) {
                throw new IllegalArgumentException("participantSubject is missing");
            }
        } catch (RuntimeException e) {
            quarantineMalformed(entryId, delivery);
            return;
        }

        try {
            resolve(entryId, eventId, subject);
        } catch (RuntimeException e) {
            handleInfrastructureFailure(entryId, eventId, subject, delivery, e);
        }
    }

    private void resolve(String entryId, UUID eventId, String subject) {
        try {
            Fulfillment result = fulfillment.fulfill(eventId, subject);
            acknowledge(entryId);
            meters.counter("groupevent.fulfillment", "result", result.name().toLowerCase(Locale.ROOT))
                    .increment();
            if (result == Fulfillment.CONFIRMED) {
                recordLatency(entryId);
            }
        } catch (EventRegistrationException e) {
            fail(entryId, eventId, subject, RegistrationFailureReason.from(e.getReason()), 0, null, false);
        } catch (EventNotFoundException e) {
            fail(entryId, eventId, subject, RegistrationFailureReason.EVENT_NOT_FOUND, 0, null, false);
        }
    }

    /**
     * A permanent failure: durable FAILED record first, then the Redis compensation together with
     * the acknowledgement. A crash between the two leaves the entry pending, and the redelivery
     * repeats the (idempotent) record before compensating.
     */
    private void fail(String entryId, UUID eventId, String subject, RegistrationFailureReason reason,
                      long attempts, String errorClass, boolean deadLetter) {
        FailureRecord record = fulfillment.recordFailure(eventId, subject, reason);
        if (record == FailureRecord.ALREADY_ACTIVE) {
            // The participant holds an active registration: this entry is a duplicate, not a failure.
            acknowledge(entryId);
            meters.counter("groupevent.fulfillment", "result", "already_active").increment();
            return;
        }
        if (deadLetter) {
            deadLetter(entryId, eventId, subject, reason, attempts, errorClass);
        }
        GroupEventSeatStore.Compensation compensation =
                seatStore.releaseAndAcknowledge(eventId, subject, GROUP, entryId);
        meters.counter("groupevent.compensation",
                "result", compensation.applied() ? "applied" : "skipped",
                "path", deadLetter ? "retries_exhausted" : "failure").increment();
        meters.counter("groupevent.fulfillment.failed", "reason", reason.name().toLowerCase(Locale.ROOT))
                .increment();
        log.warn("Registration failed permanently: reason={} event={} subject={} compensation={}",
                reason, eventId, SubjectFingerprint.of(subject), compensation);
        if (reason == RegistrationFailureReason.CANCELLED || reason == RegistrationFailureReason.CLOSED
                || reason == RegistrationFailureReason.NOT_OPEN) {
            refreshMetaQuietly(eventId);
        }
    }

    private void handleInfrastructureFailure(String entryId, UUID eventId, String subject,
                                             long delivery, RuntimeException error) {
        String errorClass = error.getClass().getSimpleName();
        if (delivery < properties.getMaxAttempts()) {
            retries.increment();
            log.warn("Registration entry will be retried: event={} subject={} attempt={}/{} cause={}",
                    eventId, SubjectFingerprint.of(subject), delivery, properties.getMaxAttempts(), errorClass);
            return;
        }
        try {
            fail(entryId, eventId, subject, RegistrationFailureReason.PROCESSING_FAILED,
                    delivery, errorClass, true);
        } catch (RuntimeException finalizeError) {
            // Postgres or Redis is still unavailable: keep the entry pending, nothing is lost.
            log.error("Could not finalize a failed registration entry, it stays pending: event={} subject={} cause={}",
                    eventId, SubjectFingerprint.of(subject), finalizeError.getClass().getSimpleName());
        }
    }

    private void quarantineMalformed(String entryId, long delivery) {
        try {
            Map<String, String> context = new LinkedHashMap<>();
            context.put("streamEntryId", entryId);
            context.put("attempts", Long.toString(delivery));
            context.put("reason", "MALFORMED_ENTRY");
            context.put("deadLetteredAt", Long.toString(clock.millis()));
            addToDeadLetterStream(context);
            acknowledge(entryId);
            deadLettered.increment();
            log.error("Malformed registration stream entry dead-lettered");
        } catch (RuntimeException e) {
            log.error("Could not dead-letter a malformed stream entry, it stays pending: cause={}",
                    e.getClass().getSimpleName());
        }
    }

    private void deadLetter(String entryId, UUID eventId, String subject, RegistrationFailureReason reason,
                            long attempts, String errorClass) {
        Map<String, String> context = new LinkedHashMap<>();
        context.put("streamEntryId", entryId);
        context.put("eventId", eventId.toString());
        context.put("subjectFingerprint", SubjectFingerprint.of(subject));
        context.put("attempts", Long.toString(attempts));
        context.put("lastErrorClass", errorClass == null ? "" : errorClass);
        context.put("reason", reason.name());
        context.put("deadLetteredAt", Long.toString(clock.millis()));
        addToDeadLetterStream(context);
        deadLettered.increment();
    }

    private void addToDeadLetterStream(Map<String, String> context) {
        redisTemplate.opsForStream().add(
                StreamRecords.newRecord().in(seatStore.deadLetterKey()).ofMap(context),
                XAddOptions.maxlen(properties.getDeadLetterMaxLength()));
    }

    private void acknowledge(String entryId) {
        redisTemplate.opsForStream().acknowledge(seatStore.streamKey(), GROUP, entryId);
    }

    private void recordLatency(String entryId) {
        try {
            long admittedAt = Long.parseLong(entryId.substring(0, entryId.indexOf('-')));
            latency.record(Duration.ofMillis(Math.max(0, clock.millis() - admittedAt)));
        } catch (RuntimeException ignored) {
            // The timer is informational only.
        }
    }

    /** After a status-related failure, make the next admissions fail at the edge as well. */
    private void refreshMetaQuietly(UUID eventId) {
        try {
            groupEventService.syncAdmissionMeta(eventId);
        } catch (RuntimeException e) {
            log.warn("Could not refresh the admission meta of event {}: cause={}",
                    eventId, e.getClass().getSimpleName());
        }
    }

    private static boolean hasRedisErrorCode(RedisSystemException exception, String code) {
        String reason = exception.getMostSpecificCause().getMessage();
        return reason != null && reason.startsWith(code + " ");
    }
}
