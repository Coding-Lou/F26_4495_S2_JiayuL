package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.RedisAdmissionUnavailableException;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import com.jay.outdoor.activity.support.TestRedis;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.testcontainers.DockerClientFactory;

import static com.jay.outdoor.activity.support.Eventually.await;
import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * P0-2: a join answered 503 may or may not have executed. The failure window is a client-side
 * timeout or connection loss AFTER the admission script ran in Redis. The response says so
 * ({@code outcome = UNKNOWN}), and the status endpoint and an idempotent retry tell the truth.
 */
class GroupEventAmbiguousAdmissionTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    GroupEventService eventService;
    @Autowired
    EventRegistrationService registrationService;
    @Autowired
    GroupEventRegistrationConsumer consumer;
    @Autowired
    StringRedisTemplate redis;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    GroupEventRepository events;

    @MockitoSpyBean
    GroupEventSeatStore seatStore;

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    private GroupEvent newEvent() {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));
    }

    private ResultActions join(UUID eventId, String user) throws Exception {
        return mockMvc.perform(post("/api/group-events/{id}/registrations", eventId)
                .with(jwt().jwt(token -> token.subject(user))));
    }

    private ResultActions statusOf(UUID eventId, String user) throws Exception {
        return mockMvc.perform(get("/api/group-events/{id}/registrations/me", eventId)
                .with(jwt().jwt(token -> token.subject(user))));
    }

    private long streamEntries(UUID eventId) {
        return redis.opsForStream().range("groupevent:registrations", Range.unbounded()).stream()
                .filter(entry -> eventId.toString().equals(entry.getValue().get("eventId"))).count();
    }

    /** The command runs in Redis, then the client gives up: exactly the production failure window. */
    private void executeThenTimeOut(UUID eventId, String user) {
        doAnswer(call -> {
            call.callRealMethod();
            throw new QueryTimeoutException("Redis command timed out");
        }).doCallRealMethod().when(seatStore).admit(eventId, user);
    }

    @Test
    void unknownOutcomeIsReportedWithRetryAfter() throws Exception {
        GroupEvent event = newEvent();
        executeThenTimeOut(event.getId(), "user-a");

        join(event.getId(), "user-a")
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("REDIS_ADMISSION_UNAVAILABLE"))
                .andExpect(jsonPath("$.outcome").value("UNKNOWN"))
                .andExpect(header().string("Retry-After", "2"));
    }

    @Test
    void commandExecutedButClientTimedOutIsQueuedThenConfirmed() throws Exception {
        GroupEvent event = newEvent();
        executeThenTimeOut(event.getId(), "user-a");
        join(event.getId(), "user-a").andExpect(status().isServiceUnavailable());

        // The status endpoint tells the truth: the admission did execute.
        statusOf(event.getId(), "user-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("QUEUED"));
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));

        RegistrationStreamTestSupport.pollOnce(consumer);

        statusOf(event.getId(), "user-a")
                .andExpect(jsonPath("$.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.registration.id").isNotEmpty());
    }

    @Test
    void commandNotExecutedLeavesNotRegistered() throws Exception {
        GroupEvent event = newEvent();
        doThrow(new RedisConnectionFailureException("connection refused"))
                .doCallRealMethod().when(seatStore).admit(event.getId(), "user-a");

        join(event.getId(), "user-a")
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.outcome").value("UNKNOWN"));

        statusOf(event.getId(), "user-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("NOT_REGISTERED"));
        assertEquals(12L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(0L, streamEntries(event.getId()));

        // A retry after the check admits exactly once.
        join(event.getId(), "user-a").andExpect(status().isAccepted());
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void retryAfterAnExecutedUnknownOutcomeNeverDoubleAdmits() throws Exception {
        GroupEvent event = newEvent();
        executeThenTimeOut(event.getId(), "user-a");
        join(event.getId(), "user-a").andExpect(status().isServiceUnavailable());

        // A blind retry (no status check first) is idempotent.
        join(event.getId(), "user-a")
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.status").value("QUEUED"));
        join(event.getId(), "user-a").andExpect(status().isAccepted());

        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(1L, redis.opsForSet().size("groupevent:" + event.getId() + ":admitted"));
        assertEquals(1L, streamEntries(event.getId()));
        RegistrationStreamTestSupport.pollOnce(consumer);
        join(event.getId(), "user-a")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CONFIRMED"));
        assertEquals(1, registrations.count());
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void statusReadFailureReportsNoJoinOutcome() throws Exception {
        GroupEvent event = newEvent();
        doThrow(new RedisConnectionFailureException("Redis down"))
                .when(seatStore).isAdmitted(event.getId(), "user-a");

        statusOf(event.getId(), "user-a")
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("REDIS_ADMISSION_UNAVAILABLE"))
                .andExpect(jsonPath("$.outcome").doesNotExist())
                .andExpect(header().string("Retry-After", "2"));
    }

    @Test
    void missingSeatCounterReportsNotExecuted() throws Exception {
        GroupEvent event = newEvent();
        redis.delete("groupevent:" + event.getId() + ":seats");

        join(event.getId(), "user-a")
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("SEAT_COUNTER_NOT_READY"))
                .andExpect(jsonPath("$.outcome").value("NOT_EXECUTED"))
                .andExpect(header().string("Retry-After", "2"));
        assertEquals(0L, redis.opsForSet().size("groupevent:" + event.getId() + ":admitted"));
    }

    /**
     * The real thing, no test double: Redis is frozen, the join times out on the client, Redis is
     * resumed, and the buffered admission command executes. The user is admitted although the
     * caller was told 503.
     */
    @Test
    void realRedisPauseShowsTheTimedOutAdmissionStillExecutes() {
        Mockito.reset(seatStore);
        GroupEvent event = newEvent();
        var docker = DockerClientFactory.instance().client();
        String containerId = TestRedis.INSTANCE.getContainerId();
        boolean paused = false;
        try {
            docker.pauseContainerCmd(containerId).exec();
            paused = true;
            RedisAdmissionUnavailableException failure = assertThrows(RedisAdmissionUnavailableException.class,
                    () -> registrationService.join(event.getId(), "user-a"));
            assertEquals("UNKNOWN", failure.getOutcome().name());
        } finally {
            if (paused) {
                docker.unpauseContainerCmd(containerId).exec();
            }
        }

        await("the buffered admission executes after Redis resumes", Duration.ofSeconds(15), () -> {
            try {
                return registrationService.getMyRegistrationStatus(event.getId(), "user-a")
                        .status().name().equals("QUEUED");
            } catch (RuntimeException stillRecovering) {
                return false;
            }
        });
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
        RegistrationStreamTestSupport.pollOnce(consumer);
        assertEquals("CONFIRMED", registrationService
                .getMyRegistrationStatus(event.getId(), "user-a").status().name());
        assertTrue(registrations.count() == 1);
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
        // retry is idempotent
        assertEquals("CONFIRMED", registrationService.join(event.getId(), "user-a").status().name());
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
    }
}
