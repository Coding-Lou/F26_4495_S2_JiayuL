package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.redis.GroupEventSeatStore;
import com.jay.outdoor.activity.service.GroupEventService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static com.jay.outdoor.activity.support.TestTokens.admin;
import static com.jay.outdoor.activity.support.TestTokens.user;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * The whole application with the read cache ON: the HTTP contract is unchanged, personal and admin
 * endpoints are still protected, and the cache never authorises a registration.
 */
class ReadCacheApiAndAdmissionTests extends AbstractReadCacheTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    GroupEventService eventService;
    @Autowired
    GroupEventSeatStore seatStore;
    @Autowired
    CacheInvalidationRelay relay;
    @Autowired
    CaffeineEventCache l1;

    private GroupEvent created(int capacity) {
        // Starts in 60 h: registration opened 12 h ago (start - 72 h) and closes in 12 h (start - 48 h).
        return eventService.create("organizer-1", command(Instant.now().plus(60, ChronoUnit.HOURS), capacity, 48));
    }

    private void deliverInvalidations() {
        while (relay.runOnce() > 0) {
            // drain
        }
    }

    @Test
    void anonymousDetailIsServedFromTheCacheWithTheUnchangedPublicShape() throws Exception {
        GroupEvent event = created(12);
        for (int i = 0; i < 3; i++) {
            mockMvc.perform(get("/api/group-events/{id}", event.getId()))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.id").value(event.getId().toString()))
                    .andExpect(jsonPath("$.title").value("Weekend hike"))
                    .andExpect(jsonPath("$.capacity").value(12))
                    .andExpect(jsonPath("$.registeredCount").value(0))
                    .andExpect(jsonPath("$.status").value("OPEN"))
                    .andExpect(content().string(not(containsString("organizer"))))
                    .andExpect(content().string(not(containsString("revision"))))
                    .andExpect(content().string(not(containsString("subject"))));
        }
        assertEquals(1, l1.get(event.getId()).orElseThrow().revision());
    }

    @Test
    void anUnknownEventKeepsItsNotFoundContract() throws Exception {
        UUID unknown = UUID.randomUUID();
        for (int i = 0; i < 3; i++) {
            mockMvc.perform(get("/api/group-events/{id}", unknown))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.code").value("EVENT_NOT_FOUND"));
        }
    }

    @Test
    void personalAndAdministrativeEndpointsStayProtected() throws Exception {
        GroupEvent event = created(12);
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(status().isOk());
        mockMvc.perform(get("/api/group-events/registrations/me")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId())).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events/{id}/registrations", event.getId())).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events/{id}/cancel", event.getId())).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events/{id}/cancel", event.getId()).with(user("plain-user")))
                .andExpect(status().isForbidden());
    }

    @Test
    void anAdminCancelIsVisibleInTheCachedDetailOnceTheInvalidationIsDelivered() throws Exception {
        GroupEvent event = created(12);
        deliverInvalidations();
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(jsonPath("$.status").value("OPEN"));

        mockMvc.perform(post("/api/group-events/{id}/cancel", event.getId()).with(admin("admin-1")))
                .andExpect(status().isNoContent());
        deliverInvalidations();

        mockMvc.perform(get("/api/group-events/{id}", event.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("CANCELLED"));
    }

    @Test
    void aCachedOpenEventNeverLetsAnAdmissionThroughAfterTheEventWasCancelled() throws Exception {
        GroupEvent event = created(5);
        deliverInvalidations();
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(jsonPath("$.status").value("OPEN"));

        mockMvc.perform(post("/api/group-events/{id}/cancel", event.getId()).with(admin("admin-1")))
                .andExpect(status().isNoContent());
        // The invalidation has NOT been delivered: the cached detail still says OPEN ...
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(jsonPath("$.status").value("OPEN"));
        // ... but admission uses the Redis meta and PostgreSQL, never the read cache.
        mockMvc.perform(post("/api/group-events/{id}/registrations", event.getId()).with(user("late-user")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("CANCELLED"));
    }

    @Test
    void admissionStillStopsAtCapacityWhileTheEventDetailIsCached() throws Exception {
        GroupEvent event = created(2);
        deliverInvalidations();
        mockMvc.perform(get("/api/group-events/{id}", event.getId())).andExpect(jsonPath("$.capacity").value(2));

        mockMvc.perform(post("/api/group-events/{id}/registrations", event.getId()).with(user("u1")))
                .andExpect(status().isAccepted());
        mockMvc.perform(post("/api/group-events/{id}/registrations", event.getId()).with(user("u2")))
                .andExpect(status().isAccepted());
        mockMvc.perform(post("/api/group-events/{id}/registrations", event.getId()).with(user("u3")))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("FULL"));
        assertEquals(0L, seatStore.getRemainingSeats(event.getId()), "the authoritative Redis counter, not the cache, decided");
    }
}
