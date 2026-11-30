package com.jay.outdoor.activity.service;

import java.util.Locale;
import java.util.Optional;

/** Which events a read returns, by the event's end: {@code upcoming} (not yet ended), {@code past}, or {@code all}. */
public enum EventScope {
    UPCOMING, PAST, ALL;

    /** Wire values are exactly {@code upcoming}, {@code past} and {@code all}. */
    public static Optional<EventScope> fromWire(String value) {
        for (EventScope scope : values()) {
            if (scope.name().toLowerCase(Locale.ROOT).equals(value)) {
                return Optional.of(scope);
            }
        }
        return Optional.empty();
    }
}
