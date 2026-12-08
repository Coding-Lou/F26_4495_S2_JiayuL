package com.jay.outdoor.activity.events;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

import java.time.Duration;

/**
 * Domain outbox of registration lifecycle events ({@code activity.events.domain-outbox.*}). With
 * {@code enabled=false} (the default) the two write paths behave exactly as before this feature
 * existed: no row, no extra statement, no meter.
 *
 * @param enabled         writes {@code RegistrationConfirmed} / {@code RegistrationCancelled} rows
 * @param retention       rows older than this are deleted by the cleanup; Debezium's outbox router
 *                        ignores deletes, so retention only bounds the table, never a downstream
 * @param cleanupInterval delay between two cleanup runs
 * @param cleanupBatch    rows deleted per statement (one bounded DELETE per batch, never one huge one)
 * @param statsInterval   delay between two refreshes of the table gauges (one cheap aggregate query)
 */
@ConfigurationProperties(prefix = "activity.events.domain-outbox")
public record DomainOutboxProperties(
        @DefaultValue("false") boolean enabled,
        @DefaultValue("24h") Duration retention,
        @DefaultValue("60s") Duration cleanupInterval,
        @DefaultValue("500") int cleanupBatch,
        @DefaultValue("15s") Duration statsInterval
) {

    public DomainOutboxProperties {
        if (cleanupBatch < 1) {
            throw new IllegalArgumentException("activity.events.domain-outbox.cleanup-batch must be at least 1");
        }
        if (retention == null || retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("activity.events.domain-outbox.retention must be positive");
        }
    }

    public static DomainOutboxProperties disabled() {
        return new DomainOutboxProperties(false, Duration.ofHours(24), Duration.ofSeconds(60), 500, Duration.ofSeconds(15));
    }

    public static DomainOutboxProperties enabledWith(Duration retention, int cleanupBatch) {
        return new DomainOutboxProperties(true, retention, Duration.ofSeconds(60), cleanupBatch, Duration.ofSeconds(15));
    }
}
