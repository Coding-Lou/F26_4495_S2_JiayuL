package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

/**
 * Redis side of the registration pipeline. Key layout (all per event except the streams):
 * <ul>
 *   <li>{@code groupevent:{id}:seats} remaining seat counter</li>
 *   <li>{@code groupevent:{id}:admitted} set of admitted participant subjects</li>
 *   <li>{@code groupevent:{id}:meta} hash {@code status}, {@code opensAt}, {@code closesAt}
 *       (epoch milliseconds) used to decide eligibility without touching Postgres</li>
 *   <li>{@code groupevent:registrations} the admission stream, {@code groupevent:registrations:dlq}
 *       the dead-letter stream</li>
 * </ul>
 */
@Component
public class GroupEventSeatStore {
    private static final DefaultRedisScript<Long> ADMIT_SCRIPT = script("redis/admit-group-event.lua");
    private static final DefaultRedisScript<Long> RELEASE_SCRIPT = script("redis/release-group-event.lua");
    private static final DefaultRedisScript<Long> RELEASE_AND_ACK_SCRIPT =
            script("redis/release-and-ack-group-event.lua");
    private static final DefaultRedisScript<Long> LOAD_META_SCRIPT = script("redis/load-group-event-meta.lua");
    private static final String STREAM_KEY = "groupevent:registrations";
    private static final String DEAD_LETTER_KEY = "groupevent:registrations:dlq";

    private final StringRedisTemplate redis;
    private final Clock clock;

    public GroupEventSeatStore(StringRedisTemplate redis, Clock clock) {
        this.redis = redis;
        this.clock = clock;
    }

    public void setRemainingSeats(UUID eventId, long seats) {
        if (seats < 0) {
            throw new IllegalArgumentException("Remaining seats cannot be negative");
        }
        redis.opsForValue().set(seatKey(eventId), Long.toString(seats));
    }

    public Long getRemainingSeats(UUID eventId) {
        String value = redis.opsForValue().get(seatKey(eventId));
        return value == null ? null : Long.valueOf(value);
    }

    /**
     * Writes the event meta unconditionally. Call it when an event is created and whenever its
     * status or registration window changes (for example a future cancel endpoint, after the
     * Postgres update has committed).
     */
    public void setEventMeta(UUID eventId, GroupEventStatus status, Instant opensAt, Instant closesAt) {
        redis.opsForHash().putAll(metaKey(eventId), java.util.Map.of(
                "status", status.name(),
                "opensAt", Long.toString(opensAt.toEpochMilli()),
                "closesAt", Long.toString(closesAt.toEpochMilli())));
    }

    public void setEventMeta(GroupEvent event) {
        setEventMeta(event.getId(), event.getStatus(),
                event.getRegistrationOpensAt(), event.getRegistrationClosesAt());
    }

    /** Writes the meta only when absent. Returns whether it was written. */
    public boolean loadEventMetaIfAbsent(GroupEvent event) {
        Long result = redis.execute(LOAD_META_SCRIPT,
                List.of(metaKey(event.getId())),
                event.getStatus().name(),
                Long.toString(event.getRegistrationOpensAt().toEpochMilli()),
                Long.toString(event.getRegistrationClosesAt().toEpochMilli()));
        return result != null && result == 1L;
    }

    public boolean hasEventMeta(UUID eventId) {
        return Boolean.TRUE.equals(redis.hasKey(metaKey(eventId)));
    }

    public boolean isAdmitted(UUID eventId, String participantSubject) {
        Boolean admitted = redis.opsForSet().isMember(admittedKey(eventId), participantSubject);
        if (admitted == null) {
            throw new IllegalStateException("Redis did not return an admission membership result");
        }
        return admitted;
    }

    /** Admission at the application clock's current time. */
    public AdmissionResult admit(UUID eventId, String participantSubject) {
        return admit(eventId, participantSubject, clock.instant());
    }

    public AdmissionResult admit(UUID eventId, String participantSubject, Instant now) {
        Long result = redis.execute(ADMIT_SCRIPT,
                List.of(seatKey(eventId), admittedKey(eventId), STREAM_KEY, metaKey(eventId)),
                participantSubject,
                eventId.toString(),
                Long.toString(now.toEpochMilli())
        );
        if (result == null) {
            throw new IllegalStateException("Redis did not return an admission result");
        }
        return switch (result.intValue()) {
            case 0 -> AdmissionResult.ADMITTED;
            case 1 -> AdmissionResult.FULL;
            case 2 -> AdmissionResult.DUPLICATE;
            case 3 -> AdmissionResult.NOT_READY;
            case 4 -> AdmissionResult.META_MISSING;
            case 5 -> AdmissionResult.NOT_OPEN;
            case 6 -> AdmissionResult.CLOSED;
            case 7 -> AdmissionResult.CANCELLED;
            default -> throw new IllegalStateException("Unknown Redis admission result: " + result);
        };
    }

    /** Guarded release (cancel of a confirmed registration): SREM first, INCR only if removed. */
    public boolean release(UUID eventId, String participantSubject) {
        Long result = redis.execute(
                RELEASE_SCRIPT,
                List.of(seatKey(eventId), admittedKey(eventId)),
                participantSubject
        );

        if (result == null) {
            throw new IllegalStateException("Redis did not return a release result");
        }
        if (result == 1L) {
            return true;  // user removed, seat returned
        }
        if (result == 0L) {
            return false; // user was not in the set, counter unchanged
        }
        if (result == 2L) {
            throw new IllegalStateException("Seat counter is missing for event " + eventId);
        }
        throw new IllegalStateException("Unknown Redis release result: " + result);
    }

    /**
     * Compensates a permanently rejected admission and acknowledges its stream entry atomically.
     * Only the first call for an entry can release a seat.
     */
    public Compensation releaseAndAcknowledge(UUID eventId, String participantSubject,
                                              String group, String streamEntryId) {
        Long result = redis.execute(
                RELEASE_AND_ACK_SCRIPT,
                List.of(seatKey(eventId), admittedKey(eventId), STREAM_KEY),
                participantSubject, group, streamEntryId
        );
        if (result == null) {
            throw new IllegalStateException("Redis did not return a compensation result");
        }
        return switch (result.intValue()) {
            case 0 -> Compensation.ALREADY_ACKNOWLEDGED;
            case 1 -> Compensation.RELEASED;
            case 2 -> Compensation.NOT_ADMITTED;
            case 3 -> Compensation.COUNTER_MISSING;
            default -> throw new IllegalStateException("Unknown Redis compensation result: " + result);
        };
    }

    public enum Compensation {
        /** Entry acknowledged and the seat returned. */
        RELEASED,
        /** Entry acknowledged, but the participant was not admitted: nothing to return. */
        NOT_ADMITTED,
        /** Entry acknowledged, but the seat counter is missing: nothing returned. */
        COUNTER_MISSING,
        /** Someone else already acknowledged this entry: nothing returned. */
        ALREADY_ACKNOWLEDGED;

        public boolean applied() {
            return this == RELEASED;
        }
    }

    private static DefaultRedisScript<Long> script(String location) {
        DefaultRedisScript<Long> script = new DefaultRedisScript<>();
        script.setLocation(new ClassPathResource(location));
        script.setResultType(Long.class);
        return script;
    }

    private String seatKey(UUID eventId) {
        return eventKey(eventId, "seats");
    }

    String admittedKey(UUID eventId) {
        return eventKey(eventId, "admitted");
    }

    String metaKey(UUID eventId) {
        return eventKey(eventId, "meta");
    }

    private String eventKey(UUID eventId, String suffix) {
        return "groupevent:" + eventId + ":" + suffix;
    }

    String streamKey() {return STREAM_KEY;}

    String deadLetterKey() {return DEAD_LETTER_KEY;}
}
