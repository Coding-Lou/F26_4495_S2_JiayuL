package com.jay.outdoor.activity.support;

import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.repository.EventRegistrationRepository;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import org.springframework.jdbc.core.JdbcTemplate;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

import static com.jay.outdoor.activity.support.GroupEventTestRequests.TRAIL_ID;

/** Seeds events and registrations straight into Postgres (no Redis), at any point in time. */
public final class ReadFixtures {

    private final GroupEventRepository events;
    private final EventRegistrationRepository registrations;
    private final JdbcTemplate jdbc;

    public ReadFixtures(GroupEventRepository events, EventRegistrationRepository registrations, JdbcTemplate jdbc) {
        this.events = events;
        this.registrations = registrations;
        this.jdbc = jdbc;
    }

    public void clear() {
        registrations.deleteAll();
        events.deleteAll();
    }

    /** An OPEN event with capacity 10, 0 seats taken, registration window [starts - 72h, starts - 1h). */
    public GroupEvent event(String title, Instant startsAt, Instant endsAt) {
        return event(title, startsAt, endsAt, GroupEventStatus.OPEN, 0, 10);
    }

    public GroupEvent event(String title, Instant startsAt, Instant endsAt,
                            GroupEventStatus status, int seatsTaken, int capacity) {
        GroupEvent saved = events.save(new GroupEvent("organizer-secret", TRAIL_ID, title, "About " + title,
                capacity, startsAt.minus(72, ChronoUnit.HOURS), startsAt.minus(1, ChronoUnit.HOURS),
                startsAt, endsAt, Instant.now()));
        jdbc.update("UPDATE group_events SET status = ?, seats_taken = ? WHERE id = ?",
                status.name(), seatsTaken, saved.getId());
        return events.findById(saved.getId()).orElseThrow();
    }

    /** An event starting {@code startsInHours} from now (negative: already started), lasting 4 hours. */
    public GroupEvent eventAround(String title, long startsInHours) {
        Instant start = Instant.now().plus(startsInHours, ChronoUnit.HOURS);
        return event(title, start, start.plus(4, ChronoUnit.HOURS));
    }

    public EventRegistration registration(String subject, GroupEvent event, RegistrationStatus status, Instant createdAt) {
        EventRegistration saved = registrations.save(new EventRegistration(subject, event.getId(), createdAt));
        if (status != RegistrationStatus.PENDING) {
            jdbc.update("UPDATE event_registrations SET status = ?, failure_reason = ? WHERE id = ?",
                    status.name(), status == RegistrationStatus.FAILED ? "FULL" : null, saved.getId());
        }
        return registrations.findById(saved.getId()).orElseThrow();
    }

    public EventRegistration confirmed(String subject, GroupEvent event) {
        return registration(subject, event, RegistrationStatus.CONFIRMED, Instant.now());
    }

    /** Lower-case hex order: the order Postgres gives {@code uuid} columns. */
    public static int byId(UUID a, UUID b) {
        return a.toString().compareTo(b.toString());
    }
}
