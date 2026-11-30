package com.jay.outdoor.activity.entity;

import jakarta.persistence.*;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Objects;
import java.util.UUID;

@Entity
@Table(name = "event_registrations")
public class EventRegistration {
    @Id
    private UUID id;

    @Column(name = "participant_subject", nullable = false, updatable = false)
    private String participantSubject;

    @Column(name = "event_id" , nullable = false,  updatable = false)
    private UUID eventId;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    private RegistrationStatus status;

    @Enumerated(EnumType.STRING)
    @Column(name = "failure_reason", length = 32)
    private RegistrationFailureReason failureReason;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected EventRegistration() {}

    public EventRegistration(String participantSubject, UUID eventId, Instant now) {

        if (participantSubject == null || participantSubject.isEmpty()) {
            throw new IllegalArgumentException("participantSubject cannot be null or empty");
        }

        if  (eventId == null) {
            throw new IllegalArgumentException("eventId cannot be null");
        }

        this.id = UUID.randomUUID();
        this.participantSubject = participantSubject;
        this.eventId = eventId;
        this.status = RegistrationStatus.PENDING;
        this.createdAt = Objects.requireNonNull(now, "now").truncatedTo(ChronoUnit.MICROS);
        this.updatedAt = createdAt;
    }

    /** A terminal FAILED record: the admission was permanently rejected at fulfillment. */
    public static EventRegistration failed(String participantSubject, UUID eventId,
                                           RegistrationFailureReason reason, Instant now) {
        EventRegistration registration = new EventRegistration(participantSubject, eventId, now);
        registration.status = RegistrationStatus.FAILED;
        registration.failureReason = Objects.requireNonNull(reason, "reason");
        return registration;
    }

    /** Refreshes an existing FAILED record (a repeated failure of the same participant and event). */
    public void failAgain(RegistrationFailureReason reason, Instant now) {
        if (this.status != RegistrationStatus.FAILED) {
            throw new IllegalStateException("Only a failed registration can fail again");
        }
        this.failureReason = Objects.requireNonNull(reason, "reason");
        this.updatedAt = Objects.requireNonNull(now, "now").truncatedTo(ChronoUnit.MICROS);
    }

    public void confirm(Instant now) {
        if (this.status != RegistrationStatus.PENDING) {
            throw new IllegalStateException("Cannot confirm registration");
        }
        this.status = RegistrationStatus.CONFIRMED;
        this.updatedAt = Objects.requireNonNull(now, "now").truncatedTo(ChronoUnit.MICROS);
    }

    public UUID getId() {
        return id;
    }

    public String getParticipantSubject() {
        return participantSubject;
    }

    public UUID getEventId() {
        return eventId;
    }

    public RegistrationStatus getStatus() {
        return status;
    }

    public RegistrationFailureReason getFailureReason() {
        return failureReason;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }
}
