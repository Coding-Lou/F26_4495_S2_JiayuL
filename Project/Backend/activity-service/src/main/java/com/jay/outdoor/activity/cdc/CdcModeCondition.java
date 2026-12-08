package com.jay.outdoor.activity.cdc;

import org.springframework.context.annotation.Condition;
import org.springframework.context.annotation.ConditionContext;
import org.springframework.core.type.AnnotatedTypeMetadata;

import java.util.Locale;

/**
 * True when the cache is enabled and {@code activity.read-cache.invalidation.mode} is {@code CDC} or
 * {@code BOTH} (case-insensitive; an unset mode is {@code OUTBOX_RELAY}, so the default has no CDC bean at all).
 */
public class CdcModeCondition implements Condition {

    @Override
    public boolean matches(ConditionContext context, AnnotatedTypeMetadata metadata) {
        String cache = context.getEnvironment().getProperty("activity.read-cache.enabled", "true");
        if (!"true".equalsIgnoreCase(cache.trim())) {
            return false;
        }
        String mode = context.getEnvironment().getProperty("activity.read-cache.invalidation.mode", "OUTBOX_RELAY");
        String normalized = mode.trim().toUpperCase(Locale.ROOT);
        return normalized.equals("CDC") || normalized.equals("BOTH");
    }
}
