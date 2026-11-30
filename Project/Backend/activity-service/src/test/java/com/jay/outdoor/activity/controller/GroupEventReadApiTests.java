package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import com.jay.outdoor.activity.support.ReadFixtures;
import jakarta.persistence.EntityManagerFactory;
import org.hibernate.SessionFactory;
import org.hibernate.stat.Statistics;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

import static com.jay.outdoor.activity.support.TestTokens.user;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.not;
import static org.hamcrest.Matchers.nullValue;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** The read API: event list, event detail and "my registrations" (database only, no Redis). */
class GroupEventReadApiTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;
    @Autowired
    GroupEventRepository events;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    JdbcTemplate jdbc;
    @Autowired
    EntityManagerFactory entityManagerFactory;

    ReadFixtures fixtures;

    @BeforeEach
    void clean() {
        fixtures = new ReadFixtures(events, registrations, jdbc);
        fixtures.clear();
    }

    private ResultActions list(String query) throws Exception {
        return mockMvc.perform(get("/api/group-events" + query).with(user("reader")));
    }

    private ResultActions mine(String subject, String query) throws Exception {
        return mockMvc.perform(get("/api/group-events/registrations/me" + query).with(user(subject)));
    }

    // ----- list -----

    @Test
    void emptyListIsAnEmptyPageWithTheStandardShape() throws Exception {
        list("").andExpect(status().isOk())
                .andExpect(jsonPath("$.items", hasSize(0)))
                .andExpect(jsonPath("$.page").value(0))
                .andExpect(jsonPath("$.size").value(20))
                .andExpect(jsonPath("$.totalItems").value(0))
                .andExpect(jsonPath("$.totalPages").value(0));
    }

    @Test
    void itemsCarryTheContractFieldsAndNoParticipantOrOrganizerData() throws Exception {
        GroupEvent event = fixtures.event("Ridge hike", Instant.now().plus(2, ChronoUnit.DAYS),
                Instant.now().plus(2, ChronoUnit.DAYS).plus(4, ChronoUnit.HOURS), GroupEventStatus.OPEN, 3, 10);
        fixtures.confirmed("participant-1", event);

        list("").andExpect(status().isOk())
                .andExpect(jsonPath("$.items[0].id").value(event.getId().toString()))
                .andExpect(jsonPath("$.items[0].trailId").value(event.getTrailId().toString()))
                .andExpect(jsonPath("$.items[0].title").value("Ridge hike"))
                .andExpect(jsonPath("$.items[0].description").value("About Ridge hike"))
                .andExpect(jsonPath("$.items[0].capacity").value(10))
                .andExpect(jsonPath("$.items[0].registeredCount").value(3))
                .andExpect(jsonPath("$.items[0].startsAt").exists())
                .andExpect(jsonPath("$.items[0].endsAt").exists())
                .andExpect(jsonPath("$.items[0].registrationOpensAt").exists())
                .andExpect(jsonPath("$.items[0].registrationClosesAt").exists())
                .andExpect(jsonPath("$.items[0].status").value("OPEN"))
                .andExpect(jsonPath("$.items[0].createdAt").exists())
                .andExpect(jsonPath("$.items[0].seatsTaken").doesNotExist())
                .andExpect(jsonPath("$.items[0].organizerSubject").doesNotExist())
                .andExpect(jsonPath("$.items[0].participants").doesNotExist())
                .andExpect(content().string(not(containsString("organizer-secret"))))
                .andExpect(content().string(not(containsString("participant-1"))));
    }

    @Test
    void aNullDescriptionIsReturnedAsNull() throws Exception {
        GroupEvent event = fixtures.eventAround("No text", 24);
        jdbc.update("UPDATE group_events SET description = NULL WHERE id = ?", event.getId());

        list("").andExpect(jsonPath("$.items[0].description").value(nullValue()));
    }

    @Test
    void paginationWalksAcrossPagesWithoutGapsOrRepeats() throws Exception {
        List<UUID> expected = new ArrayList<>();
        for (int i = 1; i <= 5; i++) {
            expected.add(fixtures.eventAround("Event " + i, i * 24L).getId());
        }

        list("?page=0&size=2").andExpect(jsonPath("$.items", hasSize(2)))
                .andExpect(jsonPath("$.page").value(0)).andExpect(jsonPath("$.size").value(2))
                .andExpect(jsonPath("$.totalItems").value(5)).andExpect(jsonPath("$.totalPages").value(3))
                .andExpect(jsonPath("$.items[0].id").value(expected.get(0).toString()))
                .andExpect(jsonPath("$.items[1].id").value(expected.get(1).toString()));
        list("?page=1&size=2").andExpect(jsonPath("$.items", hasSize(2)))
                .andExpect(jsonPath("$.items[0].id").value(expected.get(2).toString()))
                .andExpect(jsonPath("$.items[1].id").value(expected.get(3).toString()));
        list("?page=2&size=2").andExpect(jsonPath("$.items", hasSize(1)))
                .andExpect(jsonPath("$.items[0].id").value(expected.get(4).toString()));
        list("?page=3&size=2").andExpect(status().isOk()).andExpect(jsonPath("$.items", hasSize(0)))
                .andExpect(jsonPath("$.totalItems").value(5)).andExpect(jsonPath("$.page").value(3));
    }

    @Test
    void equalStartTimesAreOrderedByIdAscending() throws Exception {
        Instant start = Instant.now().plus(3, ChronoUnit.DAYS);
        List<UUID> sameStart = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            sameStart.add(fixtures.event("Same " + i, start, start.plus(2 + i, ChronoUnit.HOURS)).getId());
        }
        UUID earlier = fixtures.eventAround("Earlier", 24).getId();
        sameStart.sort(ReadFixtures::byId);

        ResultActions result = list("");
        result.andExpect(jsonPath("$.items", hasSize(5))).andExpect(jsonPath("$.items[0].id").value(earlier.toString()));
        for (int i = 0; i < 4; i++) {
            result.andExpect(jsonPath("$.items[" + (i + 1) + "].id").value(sameStart.get(i).toString()));
        }
        // The same order is returned page by page.
        list("?size=2&page=1").andExpect(jsonPath("$.items[0].id").value(sameStart.get(1).toString()));
    }

    @Test
    void upcomingScopeKeepsEventsThatHaveNotEndedAndPastScopeTheRest() throws Exception {
        UUID ended = fixtures.eventAround("Ended", -48).getId();
        UUID ongoing = fixtures.event("Ongoing", Instant.now().minus(1, ChronoUnit.HOURS),
                Instant.now().plus(1, ChronoUnit.HOURS)).getId();
        UUID future = fixtures.eventAround("Future", 48).getId();

        list("").andExpect(jsonPath("$.totalItems").value(2))
                .andExpect(jsonPath("$.items[0].id").value(ongoing.toString()))
                .andExpect(jsonPath("$.items[1].id").value(future.toString()));
        list("?scope=upcoming").andExpect(jsonPath("$.totalItems").value(2));
        list("?scope=past").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].id").value(ended.toString()));
        list("?scope=all").andExpect(jsonPath("$.totalItems").value(3))
                .andExpect(jsonPath("$.items[0].id").value(ended.toString()))
                .andExpect(jsonPath("$.items[1].id").value(ongoing.toString()))
                .andExpect(jsonPath("$.items[2].id").value(future.toString()));
    }

    @Test
    void pastScopeIsNewestFirstWithIdAscendingTies() throws Exception {
        Instant sameStart = Instant.now().minus(5, ChronoUnit.DAYS);
        UUID a = fixtures.event("Tie A", sameStart, sameStart.plus(1, ChronoUnit.HOURS)).getId();
        UUID b = fixtures.event("Tie B", sameStart, sameStart.plus(2, ChronoUnit.HOURS)).getId();
        UUID older = fixtures.eventAround("Older", -24 * 30).getId();
        UUID newer = fixtures.eventAround("Newer", -24 * 2).getId();
        List<UUID> ties = new ArrayList<>(List.of(a, b));
        ties.sort(ReadFixtures::byId);

        list("?scope=past").andExpect(jsonPath("$.items", hasSize(4)))
                .andExpect(jsonPath("$.items[0].id").value(newer.toString()))
                .andExpect(jsonPath("$.items[1].id").value(ties.get(0).toString()))
                .andExpect(jsonPath("$.items[2].id").value(ties.get(1).toString()))
                .andExpect(jsonPath("$.items[3].id").value(older.toString()));
    }

    @Test
    void statusFilterAppliesWithEveryScope() throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        UUID open = fixtures.event("Open", start, start.plus(2, ChronoUnit.HOURS)).getId();
        UUID cancelled = fixtures.event("Cancelled", start.plus(1, ChronoUnit.HOURS),
                start.plus(3, ChronoUnit.HOURS), GroupEventStatus.CANCELLED, 0, 10).getId();
        UUID completed = fixtures.event("Completed", start.plus(2, ChronoUnit.HOURS),
                start.plus(4, ChronoUnit.HOURS), GroupEventStatus.COMPLETED, 0, 10).getId();
        Instant past = Instant.now().minus(3, ChronoUnit.DAYS);
        UUID pastCancelled = fixtures.event("Past cancelled", past, past.plus(2, ChronoUnit.HOURS),
                GroupEventStatus.CANCELLED, 0, 10).getId();

        list("?status=OPEN").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].id").value(open.toString()));
        list("?status=CANCELLED").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].id").value(cancelled.toString()));
        list("?status=COMPLETED").andExpect(jsonPath("$.items[0].id").value(completed.toString()));
        list("").andExpect(jsonPath("$.totalItems").value(3));
        list("?scope=past&status=CANCELLED").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].id").value(pastCancelled.toString()));
        list("?scope=past&status=OPEN").andExpect(jsonPath("$.totalItems").value(0));
        list("?scope=all&status=CANCELLED").andExpect(jsonPath("$.totalItems").value(2));
    }

    @Test
    void theMaximumPageSizeIsAccepted() throws Exception {
        for (int i = 0; i < 3; i++) {
            fixtures.eventAround("E" + i, 24 + i);
        }
        list("?size=50").andExpect(status().isOk()).andExpect(jsonPath("$.size").value(50))
                .andExpect(jsonPath("$.items", hasSize(3))).andExpect(jsonPath("$.totalPages").value(1));
        list("?size=1").andExpect(status().isOk()).andExpect(jsonPath("$.totalPages").value(3));
    }

    @ParameterizedTest
    @CsvSource({
            "page=-1,page", "page=abc,page", "page=,page", "page=1.5,page", "page=2147483647&size=50,page",
            "size=0,size", "size=51,size", "size=-5,size", "size=abc,size", "size=,size",
            "scope=soon,scope", "scope=UPCOMING,scope", "scope=,scope",
            "status=DONE,status", "status=open,status", "status=,status"
    })
    void invalidParametersAreRejectedNotClamped(String query, String field) throws Exception {
        list("?" + query).andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"))
                .andExpect(jsonPath("$.errors[0].field").value(field))
                .andExpect(jsonPath("$.errors[0].message").isNotEmpty());
        mine("user-a", "?" + query.replaceAll("status=[^&]*", "")).andExpect(
                query.startsWith("status") ? status().isOk() : status().isBadRequest());
    }

    @Test
    void everyInvalidParameterIsReportedTogether() throws Exception {
        list("?page=-1&size=99&scope=x&status=y").andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors", hasSize(4)));
    }

    @Test
    void onlyPersonalReadsRequireAuthentication() throws Exception {
        // Public discovery (homepage): the list and one event by id are readable without a token.
        // The full matrix is in GroupEventPublicReadSecurityTests.
        mockMvc.perform(get("/api/group-events")).andExpect(status().isOk());
        mockMvc.perform(get("/api/group-events/{id}", UUID.randomUUID())).andExpect(status().isNotFound());
        // A user's own registrations stay protected.
        mockMvc.perform(get("/api/group-events/registrations/me")).andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", UUID.randomUUID()))
                .andExpect(status().isUnauthorized());
    }

    // ----- detail -----

    @Test
    void detailReturnsTheEventFields() throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = fixtures.event("Detail", start, start.plus(4, ChronoUnit.HOURS),
                GroupEventStatus.OPEN, 4, 12);

        mockMvc.perform(get("/api/group-events/{id}", event.getId()).with(user("reader")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(event.getId().toString()))
                .andExpect(jsonPath("$.trailId").value(event.getTrailId().toString()))
                .andExpect(jsonPath("$.title").value("Detail"))
                .andExpect(jsonPath("$.capacity").value(12))
                .andExpect(jsonPath("$.registeredCount").value(4))
                .andExpect(jsonPath("$.registrationOpensAt").exists())
                .andExpect(jsonPath("$.registrationClosesAt").exists())
                .andExpect(jsonPath("$.status").value("OPEN"))
                .andExpect(jsonPath("$.organizerSubject").doesNotExist())
                .andExpect(content().string(not(containsString("organizer-secret"))));
    }

    @Test
    void detailOfAnUnknownEventIsNotFound() throws Exception {
        mockMvc.perform(get("/api/group-events/{id}", UUID.randomUUID()).with(user("reader")))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EVENT_NOT_FOUND"));
    }

    @Test
    void aMalformedEventIdIsSpringsPlainBadRequest() throws Exception {
        mockMvc.perform(get("/api/group-events/not-a-uuid").with(user("reader")))
                .andExpect(status().isBadRequest())
                .andExpect(content().string(not(containsString("VALIDATION_ERROR"))));
    }

    @Test
    void fullClosedCancelledAndCompletedEventsAreStillReadable() throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        Instant end = start.plus(2, ChronoUnit.HOURS);
        GroupEvent full = fixtures.event("Full", start, end, GroupEventStatus.OPEN, 10, 10);
        GroupEvent closed = fixtures.event("Closed", start, end);
        jdbc.update("UPDATE group_events SET registration_opens_at = ?, registration_closes_at = ? WHERE id = ?",
                java.sql.Timestamp.from(Instant.now().minus(3, ChronoUnit.DAYS)),
                java.sql.Timestamp.from(Instant.now().minus(1, ChronoUnit.DAYS)), closed.getId());
        GroupEvent cancelled = fixtures.event("Cancelled", start, end, GroupEventStatus.CANCELLED, 0, 10);
        GroupEvent completed = fixtures.event("Completed", start, end, GroupEventStatus.COMPLETED, 2, 10);

        for (GroupEvent event : List.of(full, closed, cancelled, completed)) {
            mockMvc.perform(get("/api/group-events/{id}", event.getId()).with(user("reader")))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.title").value(event.getTitle()))
                    .andExpect(jsonPath("$.status").value(event.getStatus().name()));
        }
        mockMvc.perform(get("/api/group-events/{id}", full.getId()).with(user("reader")))
                .andExpect(jsonPath("$.registeredCount").value(10)).andExpect(jsonPath("$.capacity").value(10));
    }

    // ----- my registrations -----

    @Test
    void emptyRegistrationsAreAnEmptyPage() throws Exception {
        fixtures.eventAround("Someone else's", 24);
        mine("nobody", "").andExpect(status().isOk())
                .andExpect(jsonPath("$.items", hasSize(0)))
                .andExpect(jsonPath("$.totalItems").value(0))
                .andExpect(jsonPath("$.totalPages").value(0))
                .andExpect(jsonPath("$.size").value(20));
    }

    @Test
    void registrationItemsCarryTheContractFields() throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        GroupEvent event = fixtures.event("Mine", start, start.plus(3, ChronoUnit.HOURS));
        EventRegistration registration = fixtures.registration("user-a", event, RegistrationStatus.CONFIRMED,
                Instant.now().minus(1, ChronoUnit.HOURS));

        mine("user-a", "").andExpect(status().isOk())
                .andExpect(jsonPath("$.items", hasSize(1)))
                .andExpect(jsonPath("$.items[0].registrationId").value(registration.getId().toString()))
                .andExpect(jsonPath("$.items[0].eventId").value(event.getId().toString()))
                .andExpect(jsonPath("$.items[0].eventTitle").value("Mine"))
                .andExpect(jsonPath("$.items[0].eventStartsAt").exists())
                .andExpect(jsonPath("$.items[0].eventEndsAt").exists())
                .andExpect(jsonPath("$.items[0].eventStatus").value("OPEN"))
                .andExpect(jsonPath("$.items[0].registrationStatus").value("CONFIRMED"))
                .andExpect(jsonPath("$.items[0].registeredAt").exists())
                .andExpect(jsonPath("$.items[0].participantSubject").doesNotExist())
                .andExpect(content().string(not(containsString("user-a"))))
                .andExpect(content().string(not(containsString("organizer-secret"))));
        assertEquals(registration.getCreatedAt(),
                registrations.findById(registration.getId()).orElseThrow().getCreatedAt());
    }

    @Test
    void aUserNeverSeesAnotherUsersRegistrations() throws Exception {
        GroupEvent shared = fixtures.eventAround("Shared", 48);
        GroupEvent onlyB = fixtures.eventAround("Only B", 72);
        EventRegistration a = fixtures.confirmed("user-a", shared);
        EventRegistration b = fixtures.confirmed("user-b", shared);
        EventRegistration b2 = fixtures.confirmed("user-b", onlyB);

        mine("user-a", "").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items", hasSize(1)))
                .andExpect(jsonPath("$.items[0].registrationId").value(a.getId().toString()))
                .andExpect(content().string(not(containsString(b.getId().toString()))))
                .andExpect(content().string(not(containsString(b2.getId().toString()))));
        mine("user-b", "").andExpect(jsonPath("$.totalItems").value(2))
                .andExpect(content().string(not(containsString(a.getId().toString()))));
        mine("user-c", "").andExpect(jsonPath("$.totalItems").value(0));
    }

    @Test
    void theCallerCannotChooseWhoseRegistrationsAreRead() throws Exception {
        GroupEvent event = fixtures.eventAround("Event", 48);
        fixtures.confirmed("user-b", event);

        mine("user-a", "?subject=user-b&participantSubject=user-b&owner=user-b&userId=user-b")
                .andExpect(status().isOk()).andExpect(jsonPath("$.totalItems").value(0));
        mockMvc.perform(get("/api/group-events/registrations/me").header("X-User", "user-b").with(user("user-a")))
                .andExpect(jsonPath("$.totalItems").value(0));
    }

    @Test
    void scopeIsAppliedToTheEventEnd() throws Exception {
        GroupEvent ended = fixtures.eventAround("Ended", -72);
        GroupEvent ongoing = fixtures.event("Ongoing", Instant.now().minus(1, ChronoUnit.HOURS),
                Instant.now().plus(1, ChronoUnit.HOURS));
        GroupEvent future = fixtures.eventAround("Future", 72);
        fixtures.confirmed("user-a", ended);
        fixtures.confirmed("user-a", ongoing);
        fixtures.confirmed("user-a", future);

        mine("user-a", "").andExpect(jsonPath("$.totalItems").value(2))
                .andExpect(jsonPath("$.items[0].eventId").value(ongoing.getId().toString()))
                .andExpect(jsonPath("$.items[1].eventId").value(future.getId().toString()));
        mine("user-a", "?scope=past").andExpect(jsonPath("$.totalItems").value(1))
                .andExpect(jsonPath("$.items[0].eventId").value(ended.getId().toString()));
        mine("user-a", "?scope=all").andExpect(jsonPath("$.totalItems").value(3))
                .andExpect(jsonPath("$.items[0].eventId").value(ended.getId().toString()));
    }

    @Test
    void registrationsAreOrderedByEventStartThenNewestRegistrationThenId() throws Exception {
        GroupEvent first = fixtures.eventAround("First", 24);
        GroupEvent second = fixtures.eventAround("Second", 48);
        GroupEvent third = fixtures.eventAround("Third", 72);
        fixtures.confirmed("user-a", third);
        fixtures.confirmed("user-a", first);
        fixtures.confirmed("user-a", second);

        mine("user-a", "").andExpect(jsonPath("$.items[0].eventId").value(first.getId().toString()))
                .andExpect(jsonPath("$.items[1].eventId").value(second.getId().toString()))
                .andExpect(jsonPath("$.items[2].eventId").value(third.getId().toString()));

        GroupEvent pastOld = fixtures.eventAround("Past old", -24 * 20);
        GroupEvent pastNew = fixtures.eventAround("Past new", -24 * 3);
        fixtures.confirmed("user-a", pastOld);
        fixtures.confirmed("user-a", pastNew);
        mine("user-a", "?scope=past").andExpect(jsonPath("$.items[0].eventId").value(pastNew.getId().toString()))
                .andExpect(jsonPath("$.items[1].eventId").value(pastOld.getId().toString()));
    }

    @Test
    void severalRowsForOneEventAreAllReturnedNewestRegistrationFirst() throws Exception {
        GroupEvent event = fixtures.eventAround("Retried", 48);
        Instant now = Instant.now();
        EventRegistration failed = fixtures.registration("user-a", event, RegistrationStatus.FAILED,
                now.minus(2, ChronoUnit.HOURS));
        EventRegistration cancelled = fixtures.registration("user-a", event, RegistrationStatus.CANCELLED,
                now.minus(90, ChronoUnit.MINUTES));
        EventRegistration confirmed = fixtures.registration("user-a", event, RegistrationStatus.CONFIRMED,
                now.minus(1, ChronoUnit.HOURS));

        mine("user-a", "").andExpect(jsonPath("$.totalItems").value(3))
                .andExpect(jsonPath("$.items[0].registrationId").value(confirmed.getId().toString()))
                .andExpect(jsonPath("$.items[0].registrationStatus").value("CONFIRMED"))
                .andExpect(jsonPath("$.items[1].registrationId").value(cancelled.getId().toString()))
                .andExpect(jsonPath("$.items[2].registrationId").value(failed.getId().toString()))
                .andExpect(jsonPath("$.items[2].registrationStatus").value("FAILED"));
    }

    @Test
    void equalStartAndRegistrationTimesFallBackToTheRegistrationId() throws Exception {
        Instant start = Instant.now().plus(2, ChronoUnit.DAYS);
        Instant registeredAt = Instant.now().minus(1, ChronoUnit.HOURS);
        List<UUID> ids = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            GroupEvent event = fixtures.event("Twin " + i, start, start.plus(2 + i, ChronoUnit.HOURS));
            ids.add(fixtures.registration("user-a", event, RegistrationStatus.CONFIRMED, registeredAt).getId());
        }
        ids.sort(ReadFixtures::byId);

        ResultActions result = mine("user-a", "");
        for (int i = 0; i < 4; i++) {
            result.andExpect(jsonPath("$.items[" + i + "].registrationId").value(ids.get(i).toString()));
        }
        mine("user-a", "?size=3&page=1").andExpect(jsonPath("$.items[0].registrationId").value(ids.get(3).toString()));
    }

    @Test
    void everyRegistrationStatusAndTheEventStatusAreReported() throws Exception {
        List<RegistrationStatus> statuses = List.of(RegistrationStatus.CONFIRMED, RegistrationStatus.PENDING,
                RegistrationStatus.REVIEW, RegistrationStatus.WAITLISTED, RegistrationStatus.CANCELLED,
                RegistrationStatus.FAILED);
        for (int i = 0; i < statuses.size(); i++) {
            Instant start = Instant.now().plus(24L * (i + 1), ChronoUnit.HOURS);
            GroupEventStatus eventStatus = i == 0 ? GroupEventStatus.CANCELLED : GroupEventStatus.OPEN;
            GroupEvent event = fixtures.event("E" + i, start, start.plus(2, ChronoUnit.HOURS), eventStatus, 0, 10);
            fixtures.registration("user-a", event, statuses.get(i), Instant.now());
        }

        ResultActions result = mine("user-a", "");
        result.andExpect(jsonPath("$.totalItems").value(6));
        for (int i = 0; i < statuses.size(); i++) {
            result.andExpect(jsonPath("$.items[" + i + "].registrationStatus").value(statuses.get(i).name()));
        }
        result.andExpect(jsonPath("$.items[0].eventStatus").value("CANCELLED"))
                .andExpect(jsonPath("$.items[1].eventStatus").value("OPEN"));
    }

    @Test
    void registrationsPaginate() throws Exception {
        List<UUID> expected = new ArrayList<>();
        for (int i = 1; i <= 5; i++) {
            GroupEvent event = fixtures.eventAround("E" + i, 24L * i);
            expected.add(fixtures.confirmed("user-a", event).getId());
        }
        mine("user-a", "?size=2").andExpect(jsonPath("$.items", hasSize(2)))
                .andExpect(jsonPath("$.totalItems").value(5)).andExpect(jsonPath("$.totalPages").value(3));
        mine("user-a", "?size=2&page=2").andExpect(jsonPath("$.items", hasSize(1)))
                .andExpect(jsonPath("$.items[0].registrationId").value(expected.get(4).toString()));
        mine("user-a", "?size=2&page=3").andExpect(jsonPath("$.items", hasSize(0)));
        mine("user-a", "?size=51").andExpect(status().isBadRequest());
    }

    @Test
    void theLiteralPathIsNotShadowedByTheEventIdRoutes() throws Exception {
        GroupEvent event = fixtures.eventAround("Event", 48);
        fixtures.confirmed("user-a", event);

        // The page shape, not "registrations" parsed as an event id (400) or a 404.
        mine("user-a", "").andExpect(status().isOk()).andExpect(jsonPath("$.items", hasSize(1)))
                .andExpect(jsonPath("$.totalItems").value(1));
        // The parametrised routes still resolve to their own handlers.
        mockMvc.perform(get("/api/group-events/{id}", event.getId()).with(user("user-a")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.title").value("Event"));
        mockMvc.perform(get("/api/group-events/{id}/registrations/me", event.getId()).with(user("user-a")))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("CONFIRMED"))
                .andExpect(jsonPath("$.registration.eventId").value(event.getId().toString()));
    }

    // ----- query count -----

    @Test
    void myRegistrationsUseAConstantNumberOfStatementsWhateverThePageHolds() throws Exception {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();

        for (int i = 0; i < 3; i++) {
            fixtures.confirmed("user-a", fixtures.eventAround("Few " + i, 24L * (i + 1)));
        }
        mine("user-a", "?size=3").andExpect(jsonPath("$.items", hasSize(3)));  // warm up
        statistics.clear();
        mine("user-a", "?size=3").andExpect(jsonPath("$.items", hasSize(3)));
        long withThree = statistics.getPrepareStatementCount();

        for (int i = 0; i < 20; i++) {
            fixtures.confirmed("user-a", fixtures.eventAround("Many " + i, 100L + i));
        }
        statistics.clear();
        mine("user-a", "?size=20").andExpect(jsonPath("$.items", hasSize(20)));
        long withTwenty = statistics.getPrepareStatementCount();

        assertEquals(withThree, withTwenty, "statements must not grow with the number of rows");
        assertTrue(withTwenty <= 2, "one join query plus at most one count query, was " + withTwenty);
        assertEquals(0, statistics.getEntityLoadCount(), "no entity is loaded for the projection");
    }

    @Test
    void theEventListUsesAConstantNumberOfStatements() throws Exception {
        Statistics statistics = entityManagerFactory.unwrap(SessionFactory.class).getStatistics();
        for (int i = 0; i < 25; i++) {
            fixtures.eventAround("Event " + i, 24L + i);
        }
        list("?size=25").andExpect(jsonPath("$.items", hasSize(25)));  // warm up
        statistics.clear();
        list("?size=10").andExpect(jsonPath("$.items", hasSize(10)));
        assertTrue(statistics.getPrepareStatementCount() <= 2,
                "one page query plus one count query, was " + statistics.getPrepareStatementCount());
        statistics.clear();
        list("?size=25").andExpect(jsonPath("$.items", hasSize(25)));
        assertTrue(statistics.getPrepareStatementCount() <= 2);
    }

    @Test
    void pagesAreSortedByTheContractOrderNotByTheCaller() throws Exception {
        for (int i = 0; i < 6; i++) {
            fixtures.eventAround("E" + i, 200L - i * 10);
        }
        list("?sort=title,desc&order=desc").andExpect(status().isOk());
        String body = list("").andReturn().getResponse().getContentAsString();
        List<String> starts = new ArrayList<>(
                com.jayway.jsonpath.JsonPath.<List<String>>read(body, "$.items[*].startsAt"));
        List<String> sorted = new ArrayList<>(starts);
        sorted.sort(Comparator.comparing(Instant::parse));
        assertEquals(sorted, starts);
    }
}
