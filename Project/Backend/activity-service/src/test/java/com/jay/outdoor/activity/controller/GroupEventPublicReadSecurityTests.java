package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.entity.GroupEvent;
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
import org.springframework.test.web.servlet.MockMvc;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static com.jay.outdoor.activity.support.TestTokens.admin;
import static com.jay.outdoor.activity.support.TestTokens.user;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * Security regression for public event discovery: an anonymous caller may read exactly the event list
 * and one event by its UUID. Everything else, including every personal and administrative endpoint,
 * still needs a token (and, for create and cancel, the event-admin role).
 */
class GroupEventPublicReadSecurityTests extends AbstractIntegrationTest {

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

    @BeforeEach
    void clean() {
        registrations.deleteAll();
        events.deleteAll();
        RegistrationStreamTestSupport.clearAndEnsureGroup(redis, seatStore, consumer);
    }

    private GroupEvent event() {
        return eventService.create("organizer-1", command(Instant.now().plus(10, ChronoUnit.DAYS)));
    }

    @Test
    void anonymousCanReadTheEventList() throws Exception {
        event();
        mockMvc.perform(get("/api/group-events"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.items.length()").value(1));
    }

    @Test
    void anonymousCanReadOneEventAndItCarriesNoPersonalData() throws Exception {
        GroupEvent created = event();
        mockMvc.perform(get("/api/group-events/{id}", created.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(created.getId().toString()))
                .andExpect(content().string(not(containsString("subject"))))
                .andExpect(content().string(not(containsString("email"))))
                .andExpect(content().string(not(containsString("participant"))))
                .andExpect(content().string(not(containsString("organizer"))));
    }

    @Test
    void anonymousListFilterErrorsAreStillValidationErrorsNotAuthenticationErrors() throws Exception {
        mockMvc.perform(get("/api/group-events").param("size", "0"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void anonymousCannotReachAnyPersonalEndpoint() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(get("/api/group-events/registrations/me")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", id)).andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events/{id}/registrations", id)).andExpect(status().isUnauthorized());
        mockMvc.perform(delete("/api/group-events/{id}/registrations", id)).andExpect(status().isUnauthorized());
    }

    @Test
    void anonymousCannotCreateOrCancelAnEvent() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(post("/api/group-events").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events/{id}/cancel", id)).andExpect(status().isUnauthorized());
    }

    @Test
    void thePublicRuleOnlyMatchesAUuid() throws Exception {
        // Not an id, so not public: a future or accidental path under /api/group-events stays protected.
        mockMvc.perform(get("/api/group-events/registrations")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/group-events/not-a-uuid")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/group-events/" + UUID.randomUUID() + "/x")).andExpect(status().isUnauthorized());
    }

    @Test
    void onlyGetIsPublic() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(post("/api/group-events/{id}", id)).andExpect(status().isUnauthorized());
        mockMvc.perform(delete("/api/group-events/{id}", id)).andExpect(status().isUnauthorized());
    }

    @Test
    void authenticatedUserStillCannotCreateOrCancel() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(post("/api/group-events").with(user("u-1")).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/api/group-events/{id}/cancel", id).with(user("u-1")))
                .andExpect(status().isForbidden());
    }

    @Test
    void authenticatedUserKeepsPersonalAccess() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", id).with(user("u-1")))
                .andExpect(status().isOk());
        mockMvc.perform(get("/api/group-events/registrations/me").with(user("u-1")))
                .andExpect(status().isOk());
    }

    @Test
    void eventAdminStillMayCancel() throws Exception {
        UUID id = event().getId();
        mockMvc.perform(post("/api/group-events/{id}/cancel", id).with(admin("a-1")))
                .andExpect(status().isNoContent());
    }
}
