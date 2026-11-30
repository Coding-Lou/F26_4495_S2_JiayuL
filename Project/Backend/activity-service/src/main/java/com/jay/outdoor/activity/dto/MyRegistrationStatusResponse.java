package com.jay.outdoor.activity.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.jay.outdoor.activity.entity.EventRegistration;
import com.jay.outdoor.activity.entity.RegistrationFailureReason;
import java.util.Objects;

/**
 * The caller's registration state. {@code reason} is present only for {@code FAILED}
 * (CANCELLED, NOT_OPEN, CLOSED, FULL, EVENT_NOT_FOUND or PROCESSING_FAILED) and is omitted otherwise,
 * so every other status keeps its original shape.
 */
public record MyRegistrationStatusResponse(
        Status status,
        EventRegistrationResponse registration,
        @JsonInclude(JsonInclude.Include.NON_NULL) String reason
) {
    public MyRegistrationStatusResponse(Status status, EventRegistrationResponse registration) {
        this(status, registration, null);
    }

    public enum Status {
        CONFIRMED,
        PENDING,
        QUEUED,
        REVIEW,
        WAITLISTED,
        NOT_REGISTERED,
        FAILED
    }

    public static MyRegistrationStatusResponse fromRegistration(EventRegistration registration) {
        Objects.requireNonNull(registration, "registration");
        Status status = switch (registration.getStatus()) {
            case CONFIRMED -> Status.CONFIRMED;
            case PENDING -> Status.PENDING;
            case REVIEW -> Status.REVIEW;
            case WAITLISTED -> Status.WAITLISTED;
            case CANCELLED, FAILED -> throw new IllegalArgumentException("Registration is not active");
        };
        return new MyRegistrationStatusResponse(status, EventRegistrationResponse.from(registration));
    }

    public static MyRegistrationStatusResponse queued() {
        return new MyRegistrationStatusResponse(Status.QUEUED, null);
    }

    public static MyRegistrationStatusResponse notRegistered() {
        return new MyRegistrationStatusResponse(Status.NOT_REGISTERED, null);
    }

    public static MyRegistrationStatusResponse failed(RegistrationFailureReason reason) {
        return new MyRegistrationStatusResponse(Status.FAILED, null,
                (reason == null ? RegistrationFailureReason.PROCESSING_FAILED : reason).name());
    }
}
