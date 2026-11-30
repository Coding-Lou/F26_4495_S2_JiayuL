package com.jay.outdoor.activity.service;

import java.util.List;

/** One or more invalid read parameters; becomes 400 {@code VALIDATION_ERROR} with {@code errors[]}. */
public class ReadRequestValidationException extends RuntimeException {

    public record FieldError(String field, String message) {
    }

    private final List<FieldError> errors;

    public ReadRequestValidationException(List<FieldError> errors) {
        super("Request validation failed");
        this.errors = List.copyOf(errors);
    }

    public List<FieldError> getErrors() {
        return errors;
    }
}
