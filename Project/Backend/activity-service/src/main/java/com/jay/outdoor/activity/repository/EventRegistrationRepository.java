package com.jay.outdoor.activity.repository;

import com.jay.outdoor.activity.dto.MyEventRegistration;
import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.RegistrationStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface EventRegistrationRepository extends JpaRepository<EventRegistration, UUID> {

    Optional<EventRegistration> findByEventIdAndParticipantSubjectAndStatusIn(UUID eventId, String participantSubject, List<RegistrationStatus> statuses);

    /** The most recent registration row of one participant for one event, whatever its status. */
    Optional<EventRegistration> findFirstByEventIdAndParticipantSubjectOrderByCreatedAtDescUpdatedAtDescIdDesc(
            UUID eventId, String participantSubject);

    @Modifying
    @Transactional
    @Query(value = """
        UPDATE event_registrations
        SET status = 'CANCELLED',
            updated_at = :now
        WHERE event_id = :eventId
          AND participant_subject = :participantSubject
          AND status = 'CONFIRMED'
        """, nativeQuery = true)
    int tryCancelRegistration(@Param("eventId") UUID eventId,
                              @Param("participantSubject") String participantSubject,
                              @Param("now") Instant now);

    /**
     * The id of the CONFIRMED registration of one participant for one event, locked until the end of
     * the transaction (FOR UPDATE), so the cancellation that follows in the same transaction acts on
     * exactly this row. Used only to name the aggregate of the domain event; must run inside a transaction.
     */
    @Query(value = """
        SELECT id FROM event_registrations
        WHERE event_id = :eventId AND participant_subject = :participantSubject AND status = 'CONFIRMED'
        FOR UPDATE
        """, nativeQuery = true)
    Optional<UUID> lockConfirmedRegistrationId(@Param("eventId") UUID eventId,
                                               @Param("participantSubject") String participantSubject);

    // "My registrations": one join query plus one count query per page, never a query per row.
    // The participant is always the token subject, supplied by the service. The order is part of
    // each query (the Pageable must be unsorted); it ends in the registration id so it is total.
    // The participant filter uses idx_event_registrations_participant_created_at; events are
    // reached through their primary key.

    /** Event not yet ended ({@code ends_at >= now}); event {@code starts_at ASC}. */
    @Query(value = """
            select new com.jay.outdoor.activity.dto.MyEventRegistration(
                r.id, e.id, e.title, e.startsAt, e.endsAt, e.status, r.status, r.createdAt)
            from EventRegistration r join GroupEvent e on e.id = r.eventId
            where r.participantSubject = :subject and e.endsAt >= :now
            order by e.startsAt asc, r.createdAt desc, r.id asc
            """,
            countQuery = """
            select count(r) from EventRegistration r join GroupEvent e on e.id = r.eventId
            where r.participantSubject = :subject and e.endsAt >= :now
            """)
    Page<MyEventRegistration> findMineUpcoming(@Param("subject") String subject,
                                               @Param("now") Instant now,
                                               Pageable pageable);

    /** Event already ended ({@code ends_at < now}); event {@code starts_at DESC}. */
    @Query(value = """
            select new com.jay.outdoor.activity.dto.MyEventRegistration(
                r.id, e.id, e.title, e.startsAt, e.endsAt, e.status, r.status, r.createdAt)
            from EventRegistration r join GroupEvent e on e.id = r.eventId
            where r.participantSubject = :subject and e.endsAt < :now
            order by e.startsAt desc, r.createdAt desc, r.id asc
            """,
            countQuery = """
            select count(r) from EventRegistration r join GroupEvent e on e.id = r.eventId
            where r.participantSubject = :subject and e.endsAt < :now
            """)
    Page<MyEventRegistration> findMinePast(@Param("subject") String subject,
                                           @Param("now") Instant now,
                                           Pageable pageable);

    /** Every registration of the participant; event {@code starts_at ASC}. */
    @Query(value = """
            select new com.jay.outdoor.activity.dto.MyEventRegistration(
                r.id, e.id, e.title, e.startsAt, e.endsAt, e.status, r.status, r.createdAt)
            from EventRegistration r join GroupEvent e on e.id = r.eventId
            where r.participantSubject = :subject
            order by e.startsAt asc, r.createdAt desc, r.id asc
            """,
            countQuery = """
            select count(r) from EventRegistration r where r.participantSubject = :subject
            """)
    Page<MyEventRegistration> findMineEvery(@Param("subject") String subject, Pageable pageable);
}
