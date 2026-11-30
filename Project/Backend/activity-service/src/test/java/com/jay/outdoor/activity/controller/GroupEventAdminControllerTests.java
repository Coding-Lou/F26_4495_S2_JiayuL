package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.redis.GroupEventRegistrationConsumer;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.redis.RegistrationStreamTestSupport;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.oauth2.jwt.BadJwtException;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.TRAIL_ID;
import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Admin authorization matrix and event cancel. Requests carry a real {@code Authorization} header and
 * the decoder is stubbed, so the application's own JWT-to-authorities converter is what is tested.
 */
class GroupEventAdminControllerTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    GroupEventService eventService;
    @Autowired
    GroupEventRepository events;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    GroupEventRegistrationConsumer consumer;
    @Autowired
    StringRedisTemplate redis;
    @Autowired
    JdbcTemplate jdbc;

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    // ----- tokens -----

    private String token(String subject, Map<String, Object> realmAccess) {
        String value = "token-" + UUID.randomUUID();
        Jwt.Builder jwt = Jwt.withTokenValue(value).header("alg", "none").subject(subject)
                .issuedAt(Instant.now()).expiresAt(Instant.now().plusSeconds(300));
        if (realmAccess != null) {
            jwt.claim("realm_access", realmAccess);
        }
        when(jwtDecoder.decode(value)).thenReturn(jwt.build());
        return "Bearer " + value;
    }

    private String admin(String subject) {
        return token(subject, Map.of("roles", List.of("offline_access", "event-admin")));
    }

    private String plainUser(String subject) {
        return token(subject, null);
    }

    private ResultActions create(String authorization) throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        var request = post("/api/group-events").contentType(MediaType.APPLICATION_JSON).content("""
                {"trailId":"%s","title":"Weekend hike","description":"Meet at the trailhead","capacity":12,
                 "registrationOpensAt":"%s","registrationClosesAt":"%s","startsAt":"%s","endsAt":"%s"}
                """.formatted(TRAIL_ID, start.minus(72, ChronoUnit.HOURS), start.minus(24, ChronoUnit.HOURS),
                start, start.plus(4, ChronoUnit.HOURS)));
        if (authorization != null) {
            request.header("Authorization", authorization);
        }
        return mockMvc.perform(request);
    }

    private ResultActions cancel(UUID eventId, String authorization) throws Exception {
        var request = post("/api/group-events/{id}/cancel", eventId);
        if (authorization != null) {
            request.header("Authorization", authorization);
        }
        return mockMvc.perform(request);
    }

    private GroupEvent newEvent(int capacity) {
        return eventService.create("organizer-a", command(Instant.now().plus(2, ChronoUnit.DAYS), capacity, 24));
    }

    private ResultActions join(UUID eventId, String authorization) throws Exception {
        return mockMvc.perform(post("/api/group-events/{id}/registrations", eventId)
                .header("Authorization", authorization));
    }

    private String metaStatus(UUID eventId) {
        return (String) redis.opsForHash().get("groupevent:" + eventId + ":meta", "status");
    }

    // ----- create: authorization matrix -----

    @Test
    void createWithoutATokenIs401() throws Exception {
        create(null).andExpect(status().isUnauthorized());
        assertEquals(0, events.count());
    }

    @Test
    void createWithAnInvalidTokenIs401() throws Exception {
        when(jwtDecoder.decode(eq("garbage"))).thenThrow(new BadJwtException("bad"));
        create("Bearer garbage").andExpect(status().isUnauthorized());
        assertEquals(0, events.count());
    }

    @Test
    void createByAnOrdinaryUserIs403WithAGenericProblem() throws Exception {
        create(plainUser("user-a")).andExpect(status().isForbidden())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.code").value("FORBIDDEN"))
                .andExpect(jsonPath("$.status").value(403))
                .andExpect(jsonPath("$.instance").value("/api/group-events"))
                .andExpect(content().string(not(containsString("event-admin"))))
                .andExpect(content().string(not(containsString("user-a"))))
                .andExpect(content().string(not(containsString("Exception"))));
        assertEquals(0, events.count());
    }

    @Test
    void createWithOtherRolesOrMalformedRoleClaimsIs403() throws Exception {
        for (Map<String, Object> realmAccess : List.of(
                Map.<String, Object>of("roles", List.of("offline_access", "uma_authorization")),
                Map.<String, Object>of("roles", List.of()),
                Map.<String, Object>of("roles", "event-admin"),
                Map.<String, Object>of("roles", List.of("ROLE_event-admin")),
                Map.<String, Object>of("roles", List.of("Event-Admin")),
                Map.<String, Object>of())) {
            create(token("user-a", realmAccess)).andExpect(status().isForbidden());
        }
        assertEquals(0, events.count());
    }

    @Test
    void aRoleOnlyInAResourceClaimOrScopeDoesNotGrantAdmin() throws Exception {
        String value = "token-" + UUID.randomUUID();
        when(jwtDecoder.decode(value)).thenReturn(Jwt.withTokenValue(value).header("alg", "none").subject("user-a")
                .issuedAt(Instant.now()).expiresAt(Instant.now().plusSeconds(60))
                .claim("scope", "event-admin")
                .claim("resource_access", Map.of("outdoor-web", Map.of("roles", List.of("event-admin"))))
                .claim("roles", List.of("event-admin")).build());
        create("Bearer " + value).andExpect(status().isForbidden());
    }

    @Test
    void createByAnAdminIs201AndRecordsTheAdminAsOrganizer() throws Exception {
        create(admin("admin-1")).andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("OPEN"))
                .andExpect(jsonPath("$.capacity").value(12));
        assertEquals("admin-1", events.findAll().getFirst().getOrganizerSubject());
    }

    // ----- cancel: authorization matrix -----

    @Test
    void cancelWithoutATokenIs401() throws Exception {
        GroupEvent event = newEvent(5);
        cancel(event.getId(), null).andExpect(status().isUnauthorized());
        assertEquals(GroupEventStatus.OPEN, events.findById(event.getId()).orElseThrow().getStatus());
    }

    @Test
    void cancelWithAnInvalidTokenIs401() throws Exception {
        when(jwtDecoder.decode(eq("garbage"))).thenThrow(new BadJwtException("bad"));
        cancel(newEvent(5).getId(), "Bearer garbage").andExpect(status().isUnauthorized());
    }

    @Test
    void cancelByAnOrdinaryUserIs403AndChangesNothing() throws Exception {
        GroupEvent event = newEvent(5);
        cancel(event.getId(), plainUser("user-a")).andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN"))
                .andExpect(content().string(not(containsString("event-admin"))));
        cancel(UUID.randomUUID(), plainUser("user-a")).andExpect(status().isForbidden());  // no existence probe
        assertEquals(GroupEventStatus.OPEN, events.findById(event.getId()).orElseThrow().getStatus());
        assertEquals("OPEN", metaStatus(event.getId()));
    }

    @Test
    void ordinaryUsersKeepTheReadAndRegistrationEndpoints() throws Exception {
        GroupEvent event = newEvent(5);
        String user = plainUser("user-a");
        mockMvc.perform(get("/api/group-events").header("Authorization", user)).andExpect(status().isOk());
        mockMvc.perform(get("/api/group-events/{id}", event.getId()).header("Authorization", user))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/group-events/registrations/me").header("Authorization", user))
                .andExpect(status().isOk());
        join(event.getId(), user).andExpect(status().isAccepted());
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId()).header("Authorization", user))
                .andExpect(status().isOk());
        mockMvc.perform(delete("/api/group-events/{id}/registrations", event.getId()).header("Authorization", user))
                .andExpect(status().isNoContent());
    }

    @Test
    void thereIsNoEditOrDeleteOfAnEventForAnyone() throws Exception {
        GroupEvent event = newEvent(5);
        String admin = admin("admin-1");
        mockMvc.perform(delete("/api/group-events/{id}", event.getId()).header("Authorization", admin))
                .andExpect(status().is4xxClientError());
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                        .put("/api/group-events/{id}", event.getId()).header("Authorization", admin)
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().is4xxClientError());
        assertEquals(1, events.count());
    }

    // ----- cancel -----

    @Test
    void anAdminCancelsAnOpenEventInPostgresAndRedis() throws Exception {
        GroupEvent event = newEvent(5);
        Instant before = events.findById(event.getId()).orElseThrow().getUpdatedAt();

        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent())
                .andExpect(content().string(""));

        GroupEvent stored = events.findById(event.getId()).orElseThrow();
        assertEquals(GroupEventStatus.CANCELLED, stored.getStatus());
        assertTrue(stored.getUpdatedAt().isAfter(before));
        assertEquals("CANCELLED", metaStatus(event.getId()));
    }

    @Test
    void cancelIsIdempotentAndRepairsAStaleMeta() throws Exception {
        GroupEvent event = newEvent(5);
        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent());
        Instant updated = events.findById(event.getId()).orElseThrow().getUpdatedAt();

        // Redis lost the synchronisation (e.g. it was down at the first call): the repeat repairs it.
        seatStore.setEventMeta(event.getId(), GroupEventStatus.OPEN,
                event.getRegistrationOpensAt(), event.getRegistrationClosesAt());
        assertEquals("OPEN", metaStatus(event.getId()));

        cancel(event.getId(), admin("admin-2")).andExpect(status().isNoContent());
        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent());

        GroupEvent stored = events.findById(event.getId()).orElseThrow();
        assertEquals(GroupEventStatus.CANCELLED, stored.getStatus());
        assertEquals(updated, stored.getUpdatedAt(), "a repeat does not touch the row");
        assertEquals("CANCELLED", metaStatus(event.getId()));
    }

    @Test
    void cancellingAnUnknownEventIs404() throws Exception {
        cancel(UUID.randomUUID(), admin("admin-1")).andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EVENT_NOT_FOUND"));
    }

    @Test
    void cancellingACompletedEventIs409ClosedAndChangesNothing() throws Exception {
        GroupEvent event = newEvent(5);
        jdbc.update("UPDATE group_events SET status = 'COMPLETED' WHERE id = ?", event.getId());

        cancel(event.getId(), admin("admin-1")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CLOSED"));

        assertEquals(GroupEventStatus.COMPLETED, events.findById(event.getId()).orElseThrow().getStatus());
        assertEquals("OPEN", metaStatus(event.getId()), "no synchronisation for a refused cancel");
    }

    @Test
    void aMalformedEventIdIsSpringsPlain400() throws Exception {
        mockMvc.perform(post("/api/group-events/not-a-uuid/cancel").header("Authorization", admin("admin-1")))
                .andExpect(status().isBadRequest())
                .andExpect(content().string(not(containsString("VALIDATION_ERROR"))));
    }

    @Test
    void afterACancelANewJoinIs409CancelledThroughTheRealAdmissionPath() throws Exception {
        GroupEvent event = newEvent(5);
        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent());

        join(event.getId(), plainUser("user-a")).andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CANCELLED"));

        assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
        assertTrue(redis.opsForSet().members("groupevent:" + event.getId() + ":admitted").isEmpty());
        RegistrationStreamTestSupport.pollOnce(consumer);
        assertEquals(0, registrations.count());
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId())
                        .header("Authorization", plainUser("user-a")))
                .andExpect(jsonPath("$.status").value("NOT_REGISTERED"));
    }

    @Test
    void confirmedRegistrationsAreLeftAsTheyAre() throws Exception {
        GroupEvent event = newEvent(5);
        String userA = plainUser("user-a");
        join(event.getId(), userA).andExpect(status().isAccepted());
        RegistrationStreamTestSupport.pollOnce(consumer);
        EventRegistration confirmed = registrations.findAll().getFirst();
        assertEquals(RegistrationStatus.CONFIRMED, confirmed.getStatus());
        long seatsLeft = seatStore.getRemainingSeats(event.getId());
        Instant updatedAt = confirmed.getUpdatedAt();

        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent());

        EventRegistration after = registrations.findById(confirmed.getId()).orElseThrow();
        assertEquals(RegistrationStatus.CONFIRMED, after.getStatus());
        assertEquals(updatedAt, after.getUpdatedAt());
        assertEquals(1, events.findById(event.getId()).orElseThrow().getSeatsTaken());
        assertEquals(seatsLeft, seatStore.getRemainingSeats(event.getId()));
        assertTrue(seatStore.isAdmitted(event.getId(), "user-a"));

        // The participant still reads CONFIRMED, and sees the event as CANCELLED in the read API.
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId()).header("Authorization", userA))
                .andExpect(jsonPath("$.status").value("CONFIRMED"));
        mockMvc.perform(get("/api/group-events/registrations/me").header("Authorization", userA))
                .andExpect(jsonPath("$.items[0].registrationStatus").value("CONFIRMED"))
                .andExpect(jsonPath("$.items[0].eventStatus").value("CANCELLED"));
        mockMvc.perform(get("/api/group-events/{id}", event.getId()).header("Authorization", userA))
                .andExpect(jsonPath("$.status").value("CANCELLED"))
                .andExpect(jsonPath("$.registeredCount").value(1));
        // A repeated join keeps the idempotent answer of an already registered user.
        join(event.getId(), userA).andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CONFIRMED"));
        // The participant may still withdraw, which returns the seat as before.
        mockMvc.perform(delete("/api/group-events/{id}/registrations", event.getId()).header("Authorization", userA))
                .andExpect(status().isNoContent());
        assertEquals(0, events.findById(event.getId()).orElseThrow().getSeatsTaken());
    }

    @Test
    void anAdmissionQueuedBeforeTheCancelEndsAsFailedCancelledWithItsSeatReturned() throws Exception {
        GroupEvent event = newEvent(5);
        String userA = plainUser("user-a");
        join(event.getId(), userA).andExpect(status().isAccepted());

        cancel(event.getId(), admin("admin-1")).andExpect(status().isNoContent());
        RegistrationStreamTestSupport.pollOnce(consumer);

        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId()).header("Authorization", userA))
                .andExpect(jsonPath("$.status").value("FAILED")).andExpect(jsonPath("$.reason").value("CANCELLED"));
        assertEquals(5L, seatStore.getRemainingSeats(event.getId()));
        assertEquals(0, events.findById(event.getId()).orElseThrow().getSeatsTaken());
    }

    @Test
    void cancellingOneEventDoesNotAffectAnother() throws Exception {
        GroupEvent cancelled = newEvent(5);
        GroupEvent other = newEvent(5);
        cancel(cancelled.getId(), admin("admin-1")).andExpect(status().isNoContent());

        join(other.getId(), plainUser("user-a")).andExpect(status().isAccepted());
        assertEquals("OPEN", metaStatus(other.getId()));
        mockMvc.perform(get("/api/group-events").param("status", "CANCELLED").header("Authorization", plainUser("x")))
                .andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].id").value(cancelled.getId().toString()));
        mockMvc.perform(get("/api/group-events").header("Authorization", plainUser("x")))
                .andExpect(header().doesNotExist("Set-Cookie"));
    }
}
