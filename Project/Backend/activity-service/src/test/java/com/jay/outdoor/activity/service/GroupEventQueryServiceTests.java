package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.MyEventRegistration;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import com.jay.outdoor.activity.support.ReadFixtures;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** The scope boundary ({@code ends_at == now}) needs a controlled clock, so the service is built by hand. */
class GroupEventQueryServiceTests extends AbstractIntegrationTest {

    private static final Instant NOW = Instant.parse("2030-06-15T12:00:00Z");

    @Autowired
    GroupEventRepository events;
    @Autowired
    EventRegistrationRepository registrations;
    @Autowired
    JdbcTemplate jdbc;

    ReadFixtures fixtures;
    GroupEventQueryService service;

    @BeforeEach
    void setUp() {
        fixtures = new ReadFixtures(events, registrations, jdbc);
        fixtures.clear();
        service = new GroupEventQueryService(events, registrations, Clock.fixed(NOW, ZoneOffset.UTC));
    }

    private GroupEvent endingAt(String title, Instant endsAt) {
        return fixtures.event(title, endsAt.minus(3, ChronoUnit.HOURS), endsAt);
    }

    private static List<String> titles(PageResponse<GroupEventSummary> page) {
        return page.items().stream().map(GroupEventSummary::title).toList();
    }

    @Test
    void anEventEndingExactlyNowIsUpcomingNotPast() {
        endingAt("before", NOW.minus(1, ChronoUnit.MICROS));
        endingAt("exactly", NOW);
        endingAt("after", NOW.plus(1, ChronoUnit.MICROS));

        assertEquals(List.of("exactly", "after"),
                titles(service.list(ReadQueries.eventList(null, null, "upcoming", null))));
        assertEquals(List.of("before"), titles(service.list(ReadQueries.eventList(null, null, "past", null))));
        assertEquals(3, service.list(ReadQueries.eventList(null, null, "all", null)).totalItems());
    }

    @Test
    void aRegistrationOfAnEventEndingExactlyNowIsUpcomingNotPast() {
        GroupEvent before = endingAt("before", NOW.minus(1, ChronoUnit.MICROS));
        GroupEvent exactly = endingAt("exactly", NOW);
        fixtures.confirmed("user-a", before);
        fixtures.confirmed("user-a", exactly);

        PageResponse<MyEventRegistration> upcoming =
                service.myRegistrations("user-a", ReadQueries.registrationList(null, null, null));
        PageResponse<MyEventRegistration> past =
                service.myRegistrations("user-a", ReadQueries.registrationList(null, null, "past"));

        assertEquals(List.of(exactly.getId()), upcoming.items().stream().map(MyEventRegistration::eventId).toList());
        assertEquals(List.of(before.getId()), past.items().stream().map(MyEventRegistration::eventId).toList());
    }

    @Test
    void aBlankSubjectIsRefused() {
        assertThrows(EventRegistrationValidationException.class,
                () -> service.myRegistrations(" ", ReadQueries.registrationList(null, null, null)));
    }

    @Test
    void defaultsAreFirstPageOfTwentyUpcomingWithNoStatusFilter() {
        ReadQueries.EventList query = ReadQueries.eventList(null, null, null, null);
        assertEquals(0, query.page());
        assertEquals(20, query.size());
        assertEquals(EventScope.UPCOMING, query.scope());
        assertEquals(null, query.status());
    }
}
