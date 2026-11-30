package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** HTTP contract of the eligibility refusals and of the terminal FAILED status (additive). */
class GroupEventRegistrationFailureControllerTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    GroupEventService eventService;
    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    GroupEventRegistrationConsumer consumer;
    @Autowired
    StringRedisTemplate redis;
    @Autowired
    JdbcTemplate jdbc;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    GroupEventRepository events;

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

    private void assertNoAdmission(UUID eventId) {
        assertEquals(12L, seatStore.getRemainingSeats(eventId));
        assertEquals(0L, redis.opsForSet().size("groupevent:" + eventId + ":admitted"));
        assertEquals(0L, redis.opsForStream().range("groupevent:registrations", Range.unbounded()).stream()
                .filter(entry -> eventId.toString().equals(entry.getValue().get("eventId"))).count());
    }

    @Test
    void joiningACancelledEventIsConflictCancelledWithoutSideEffects() throws Exception {
        GroupEvent event = newEvent();
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());
        eventService.syncAdmissionMeta(event.getId());

        join(event.getId(), "user-a")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CANCELLED"));
        assertNoAdmission(event.getId());
        statusOf(event.getId(), "user-a").andExpect(jsonPath("$.status").value("NOT_REGISTERED"));
    }

    @Test
    void joiningAClosedWindowIsConflictClosed() throws Exception {
        GroupEvent event = newEvent();
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minus(5, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(Instant.now().minus(1, ChronoUnit.SECONDS)), event.getId());
        eventService.syncAdmissionMeta(event.getId());

        join(event.getId(), "user-a")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CLOSED"));
        assertNoAdmission(event.getId());
    }

    @Test
    void joiningBeforeTheWindowOpensIsConflictNotOpen() throws Exception {
        GroupEvent event = newEvent();
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().plus(1, ChronoUnit.HOURS)),
                java.sql.Timestamp.from(Instant.now().plus(5, ChronoUnit.HOURS)), event.getId());
        eventService.syncAdmissionMeta(event.getId());

        join(event.getId(), "user-a")
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("NOT_OPEN"));
        assertNoAdmission(event.getId());
    }

    @Test
    void joiningAnUnknownEventIsNotFound() throws Exception {
        join(UUID.randomUUID(), "user-a")
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EVENT_NOT_FOUND"));
    }

    @Test
    void statusReportsFailedWithReasonAfterAPermanentRejectionAndAllowsAnotherAttempt() throws Exception {
        GroupEvent event = newEvent();
        join(event.getId(), "user-a").andExpect(status().isAccepted());
        // Postgres says full although Redis still had a seat.
        jdbc.update("UPDATE group_events SET seats_taken = capacity WHERE id = ?", event.getId());
        statusOf(event.getId(), "user-a").andExpect(jsonPath("$.status").value("QUEUED"));

        RegistrationStreamTestSupport.pollOnce(consumer);

        statusOf(event.getId(), "user-a")
                .andExpect(status().isOk())
                .andExpect(content().json("{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"FULL\"}", true));
        assertEquals(12L, seatStore.getRemainingSeats(event.getId()));
        // Other users are unaffected.
        statusOf(event.getId(), "user-b").andExpect(jsonPath("$.status").value("NOT_REGISTERED"));

        // Another attempt is possible: the admission was released and FAILED is not an active status.
        jdbc.update("UPDATE group_events SET seats_taken = 0 WHERE id = ?", event.getId());
        join(event.getId(), "user-a").andExpect(status().isAccepted());
        statusOf(event.getId(), "user-a").andExpect(jsonPath("$.status").value("QUEUED"))
                .andExpect(jsonPath("$.reason").doesNotExist());
        RegistrationStreamTestSupport.pollOnce(consumer);
        statusOf(event.getId(), "user-a")
                .andExpect(jsonPath("$.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.reason").doesNotExist());
        assertEquals(11L, seatStore.getRemainingSeats(event.getId()));
    }

    @Test
    void failedFromACancelledEventCarriesReasonCancelled() throws Exception {
        GroupEvent event = newEvent();
        join(event.getId(), "user-a").andExpect(status().isAccepted());
        jdbc.update("UPDATE group_events SET status = 'CANCELLED' WHERE id = ?", event.getId());

        RegistrationStreamTestSupport.pollOnce(consumer);

        statusOf(event.getId(), "user-a")
                .andExpect(content().json("{\"status\":\"FAILED\",\"registration\":null,\"reason\":\"CANCELLED\"}", true));
        // The failure refreshed the Redis meta: later joins are refused at admission.
        join(event.getId(), "user-b").andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CANCELLED"));
    }

    @Test
    void otherStatusesKeepTheirOriginalShapeWithoutAReasonField() throws Exception {
        GroupEvent event = newEvent();
        statusOf(event.getId(), "user-a")
                .andExpect(content().json("{\"status\":\"NOT_REGISTERED\",\"registration\":null}", true));
        join(event.getId(), "user-a")
                .andExpect(content().json("{\"status\":\"QUEUED\",\"registration\":null}", true));
        statusOf(event.getId(), "user-a")
                .andExpect(content().json("{\"status\":\"QUEUED\",\"registration\":null}", true));
        RegistrationStreamTestSupport.pollOnce(consumer);
        statusOf(event.getId(), "user-a")
                .andExpect(jsonPath("$.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.reason").doesNotExist());
    }

    @Test
    void cancellingAfterAFailureDoesNotTouchTheFailedRecord() throws Exception {
        GroupEvent event = newEvent();
        join(event.getId(), "user-a").andExpect(status().isAccepted());
        jdbc.update("UPDATE group_events SET seats_taken = capacity WHERE id = ?", event.getId());
        RegistrationStreamTestSupport.pollOnce(consumer);

        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .delete("/api/group-events/{id}/registrations", event.getId())
                        .with(jwt().jwt(token -> token.subject("user-a"))))
                .andExpect(status().isNoContent());

        statusOf(event.getId(), "user-a").andExpect(jsonPath("$.status").value("FAILED"));
        assertEquals(12L, seatStore.getRemainingSeats(event.getId()));
    }
}
