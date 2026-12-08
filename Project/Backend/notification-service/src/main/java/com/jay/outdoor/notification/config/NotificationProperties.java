package com.jay.outdoor.notification.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

import java.time.Duration;

/**
 * All {@code notification.*} settings. Every value can be overridden by an environment variable
 * through Spring's relaxed binding (for example {@code NOTIFICATION_KAFKA_TOPIC}).
 */
@ConfigurationProperties(prefix = "notification")
public record NotificationProperties(
        @DefaultValue Kafka kafka,
        @DefaultValue Consumer consumer,
        @DefaultValue Retry retry,
        @DefaultValue Inbox inbox,
        @DefaultValue PerfLab perfLab) {

    /** Which strategy the consumer uses for idempotency. */
    public enum ConsumerMode {
        /** The default and the only production mode: inbox table plus idempotent effects. */
        INBOX,
        /** Lab-only baseline for duplicate-delivery experiments: no inbox, unprotected effect. */
        UNSAFE_NO_INBOX
    }

    public record Kafka(
            @DefaultValue("events.Registration") String topic,
            @DefaultValue(".DLT") String dltSuffix,
            @DefaultValue("notification-service") String groupId,
            @DefaultValue("false") boolean createTopics,
            @DefaultValue("3") int topicPartitions,
            @DefaultValue("1") int dltPartitions) {

        public String dltTopic() {
            return topic + dltSuffix;
        }
    }

    public record Consumer(
            @DefaultValue("INBOX") ConsumerMode mode,
            @DefaultValue("1") int concurrency,
            @DefaultValue("true") boolean autoStartup) {
    }

    /**
     * Retry policy of the Kafka error handler. Retries are in-place with a seek back to the failed
     * record (never retry topics), so partition order is preserved.
     */
    public record Retry(
            @DefaultValue("200ms") Duration initialInterval,
            @DefaultValue("2.0") double multiplier,
            @DefaultValue("10s") Duration maxInterval,
            /* Retries (after the first attempt) for a transient processing failure such as a deadlock
               or a serialization failure; after that the record goes to the dead-letter topic. */
            @DefaultValue("6") int maxRetries,
            /* Retries for a business-permanent failure before the record goes to the dead-letter topic.
               0 means it is dead-lettered at the first failure. */
            @DefaultValue("0") int permanentErrorRetries) {
    }

    public record Inbox(
            @DefaultValue("7d") Duration retention,
            @DefaultValue("5m") Duration cleanupInterval,
            @DefaultValue("1000") int cleanupBatchSize,
            @DefaultValue("20") int cleanupMaxBatchesPerRun,
            @DefaultValue("15s") Duration metricsRefreshInterval) {
    }

    public record PerfLab(
            @DefaultValue("false") boolean enabled,
            @DefaultValue("") String key) {
    }
}
