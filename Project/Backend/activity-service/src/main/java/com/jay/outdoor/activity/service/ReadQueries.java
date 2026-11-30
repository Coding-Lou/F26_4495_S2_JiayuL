package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.entity.GroupEventStatus;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import java.util.ArrayList;
import java.util.List;

/**
 * Validated parameters of the read endpoints. Nothing is clamped or silently replaced: an invalid
 * value is a 400 {@code VALIDATION_ERROR} naming the field (all invalid fields at once). Absent
 * parameters take the defaults: page 0, size 20, scope {@code upcoming}, no status filter.
 */
public final class ReadQueries {

    public static final int DEFAULT_SIZE = 20;
    public static final int MAX_SIZE = 50;

    private ReadQueries() {
    }

    public record EventList(int page, int size, EventScope scope, GroupEventStatus status) {
        /** Unsorted: each repository query carries its own contract order. */
        public Pageable pageable() {
            return PageRequest.of(page, size);
        }
    }

    public record RegistrationList(int page, int size, EventScope scope) {
        public Pageable pageable() {
            return PageRequest.of(page, size);
        }
    }

    public static EventList eventList(String page, String size, String scope, String status) {
        List<ReadRequestValidationException.FieldError> errors = new ArrayList<>();
        int p = page(page, errors);
        int s = size(size, errors);
        EventScope sc = scope(scope, errors);
        GroupEventStatus st = status(status, errors);
        failIfAny(errors);
        checkOffset(p, s);
        return new EventList(p, s, sc, st);
    }

    public static RegistrationList registrationList(String page, String size, String scope) {
        List<ReadRequestValidationException.FieldError> errors = new ArrayList<>();
        int p = page(page, errors);
        int s = size(size, errors);
        EventScope sc = scope(scope, errors);
        failIfAny(errors);
        checkOffset(p, s);
        return new RegistrationList(p, s, sc);
    }

    private static int page(String raw, List<ReadRequestValidationException.FieldError> errors) {
        if (raw == null) {
            return 0;
        }
        Integer value = integer(raw);
        if (value == null) {
            errors.add(error("page", "must be an integer"));
            return 0;
        }
        if (value < 0) {
            errors.add(error("page", "must be greater than or equal to 0"));
            return 0;
        }
        return value;
    }

    private static int size(String raw, List<ReadRequestValidationException.FieldError> errors) {
        if (raw == null) {
            return DEFAULT_SIZE;
        }
        Integer value = integer(raw);
        if (value == null) {
            errors.add(error("size", "must be an integer"));
            return DEFAULT_SIZE;
        }
        if (value < 1 || value > MAX_SIZE) {
            errors.add(error("size", "must be between 1 and " + MAX_SIZE));
            return DEFAULT_SIZE;
        }
        return value;
    }

    private static EventScope scope(String raw, List<ReadRequestValidationException.FieldError> errors) {
        if (raw == null) {
            return EventScope.UPCOMING;
        }
        return EventScope.fromWire(raw).orElseGet(() -> {
            errors.add(error("scope", "must be one of upcoming, past, all"));
            return EventScope.UPCOMING;
        });
    }

    private static GroupEventStatus status(String raw, List<ReadRequestValidationException.FieldError> errors) {
        if (raw == null) {
            return null;
        }
        for (GroupEventStatus status : GroupEventStatus.values()) {
            if (status.name().equals(raw)) {
                return status;
            }
        }
        errors.add(error("status", "must be one of OPEN, CANCELLED, COMPLETED"));
        return null;
    }

    private static void checkOffset(int page, int size) {
        if ((long) page * size > Integer.MAX_VALUE) {
            throw new ReadRequestValidationException(List.of(error("page", "is too large")));
        }
    }

    private static void failIfAny(List<ReadRequestValidationException.FieldError> errors) {
        if (!errors.isEmpty()) {
            throw new ReadRequestValidationException(errors);
        }
    }

    private static Integer integer(String raw) {
        try {
            return Integer.valueOf(raw);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static ReadRequestValidationException.FieldError error(String field, String message) {
        return new ReadRequestValidationException.FieldError(field, message);
    }
}
