package com.jay.outdoor.activity.redis;

import org.springframework.data.redis.core.StringRedisTemplate;

/** Allows controller tests to drive the consumer without exposing its internal methods in production. */
public final class RegistrationStreamTestSupport {

    private RegistrationStreamTestSupport() {
    }

    public static void clearAndEnsureGroup(StringRedisTemplate redis, GroupEventSeatStore seatStore,
                                           GroupEventRegistrationConsumer consumer) {
        redis.delete(seatStore.streamKey());
        consumer.ensureGroup();
    }

    public static void pollOnce(GroupEventRegistrationConsumer consumer) {
        consumer.pollOnce();
    }

    /** Adds one more work item for (event, participant) to the registration stream, as a duplicate delivery would. */
    public static void addWorkItem(StringRedisTemplate redis, GroupEventSeatStore seatStore,
                                   java.util.UUID eventId, String participantSubject) {
        redis.opsForStream().add(seatStore.streamKey(), java.util.Map.of(
                "eventId", eventId.toString(), "participantSubject", participantSubject));
    }
}
