package com.jay.outdoor.activity.repository;

import com.jay.outdoor.activity.dto.CreateGroupEventRequest;
import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import jakarta.servlet.Registration;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.*;
import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;

public class EventRegistrationRepositoryTests extends AbstractIntegrationTest {

    private static final UUID TRAIL_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Autowired
    private GroupEventService groupEventService;

    @Autowired
    private GroupEventRepository groupEventRepository;

    @Autowired
    private EventRegistrationRepository eventRegistrationRepository;

    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void clearEvents() {
        eventRegistrationRepository.deleteAll();
        groupEventRepository.deleteAll();
    }

    @Test
    void saveEventRegistrationTest() {
        Instant start = Instant.now().plus(1, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        EventRegistration eventRegistration = new EventRegistration("user-a", event.getId(), Instant.now());
        eventRegistrationRepository.saveAndFlush(eventRegistration);

        EventRegistration found = eventRegistrationRepository.findById(eventRegistration.getId()).orElse(null);

        assertEquals(found.getStatus(), RegistrationStatus.PENDING );
    }

    @Test
    void uniqueEventRegistrationTest() {
        Instant start = Instant.now().plus(1, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        EventRegistration firstEventRegistration = new EventRegistration("user-a", event.getId(), Instant.now());
        EventRegistration secondEventRegistration = new EventRegistration("user-a", event.getId(), Instant.now());

        eventRegistrationRepository.saveAndFlush(firstEventRegistration);

        assertThrows( DataIntegrityViolationException.class, ()-> eventRegistrationRepository.saveAndFlush(secondEventRegistration));
        assertEquals(1,  eventRegistrationRepository.findAll().size());
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void uniqueConstraintErrorDoesNotLogParticipantSubject(CapturedOutput output) {
        String subject = "test-private-subject-unique-conflict-12345";
        GroupEvent event = groupEventService.create("organizer-a",
                command(Instant.now().plus(1, ChronoUnit.DAYS)));
        eventRegistrationRepository.saveAndFlush(new EventRegistration(subject, event.getId(), Instant.now()));

        assertThrows(DataIntegrityViolationException.class, () -> eventRegistrationRepository
                .saveAndFlush(new EventRegistration(subject, event.getId(), Instant.now())));
        assertFalse(output.toString().contains(subject));
    }


    @Test
    void finderIgnoresCancelledRegistrations() {
        Instant start = Instant.now().plus(1, ChronoUnit.DAYS);
        GroupEvent event = groupEventService.create("organizer-a", command(start));
        EventRegistration eventRegistration = new EventRegistration("user-a", event.getId(), Instant.now());
        eventRegistrationRepository.saveAndFlush(eventRegistration);
        Optional<EventRegistration> found = eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                eventRegistration.getEventId(),
                "user-a",
                RegistrationStatus.ACTIVE_STATUSES
        );

        assertTrue(found.isPresent());

        jdbcTemplate.update("update event_registrations set status = 'CANCELLED' where id = ?", eventRegistration.getId());
        found = eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                eventRegistration.getEventId(),
                "user-a",
                RegistrationStatus.ACTIVE_STATUSES
        );

        assertTrue(found.isEmpty());
    }


    @Test
    void failedRegistrationStoresItsReasonAndIsNotActive() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(1, ChronoUnit.DAYS)));
        eventRegistrationRepository.saveAndFlush(EventRegistration.failed("user-a", event.getId(),
                com.jay.outdoor.activity.entity.RegistrationFailureReason.CANCELLED, Instant.now()));

        EventRegistration latest = eventRegistrationRepository
                .findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc(
                        event.getId(), "user-a").orElseThrow();
        assertEquals(RegistrationStatus.FAILED, latest.getStatus());
        assertEquals(com.jay.outdoor.activity.entity.RegistrationFailureReason.CANCELLED, latest.getFailureReason());
        assertTrue(eventRegistrationRepository.findByEventIdAndParticipantSubjectAndStatusIn(
                event.getId(), "user-a", RegistrationStatus.ACTIVE_STATUSES).isEmpty());
        // FAILED does not occupy the unique active slot: a new attempt can be stored.
        eventRegistrationRepository.saveAndFlush(new EventRegistration("user-a", event.getId(), Instant.now()));
    }

    @Test
    void latestRegistrationIsTheNewestRow() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(1, ChronoUnit.DAYS)));
        Instant t0 = Instant.now().minusSeconds(60);
        eventRegistrationRepository.saveAndFlush(EventRegistration.failed("user-a", event.getId(),
                com.jay.outdoor.activity.entity.RegistrationFailureReason.FULL, t0));
        EventRegistration newer = new EventRegistration("user-a", event.getId(), t0.plusSeconds(30));
        newer.confirm(t0.plusSeconds(31));
        eventRegistrationRepository.saveAndFlush(newer);

        assertEquals(newer.getId(), eventRegistrationRepository
                .findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc(
                        event.getId(), "user-a").orElseThrow().getId());
    }

    @Test
    void failureReasonIsRejectedOnAnyStatusButFailed() {
        GroupEvent event = groupEventService.create("organizer-a", command(Instant.now().plus(1, ChronoUnit.DAYS)));
        EventRegistration pending = eventRegistrationRepository.saveAndFlush(
                new EventRegistration("user-a", event.getId(), Instant.now()));

        assertThrows(DataIntegrityViolationException.class, () -> jdbcTemplate.update(
                "UPDATE event_registrations SET failure_reason = 'FULL' WHERE id = ?", pending.getId()));
    }
}
