package com.jay.outdoor.activity.redis;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

/**
 * Tuning of the registration stream consumer ({@code activity.registration.consumer.*}).
 * Mutable on purpose so tests can change a value on the running bean.
 */
@Component
@ConfigurationProperties(prefix = "activity.registration.consumer")
public class RegistrationConsumerProperties {

    /** Entries read per poll, for new entries and for recovered pending entries each. */
    private int batchSize = 10;

    /**
     * Minimum idle time before a pending entry is reclaimed. It must exceed the longest normal
     * processing time of one entry (one short Postgres transaction), otherwise a healthy consumer
     * would be robbed of the entry it is still processing. It is also the retry backoff unit: an
     * entry is retried only after it has been idle for {@code minIdle * deliveryCount}.
     */
    private Duration minIdle = Duration.ofSeconds(30);

    /** Deliveries (first delivery included) before an entry is failed and dead-lettered. */
    private int maxAttempts = 5;

    /** How many pending entries one poll inspects when looking for reclaimable ones. */
    private int pendingScanSize = 100;

    /** Approximate cap of the dead-letter stream. */
    private long deadLetterMaxLength = 10_000;

    public int getBatchSize() {
        return batchSize;
    }

    public void setBatchSize(int batchSize) {
        this.batchSize = batchSize;
    }

    public Duration getMinIdle() {
        return minIdle;
    }

    public void setMinIdle(Duration minIdle) {
        this.minIdle = minIdle;
    }

    public int getMaxAttempts() {
        return maxAttempts;
    }

    public void setMaxAttempts(int maxAttempts) {
        this.maxAttempts = maxAttempts;
    }

    public int getPendingScanSize() {
        return pendingScanSize;
    }

    public void setPendingScanSize(int pendingScanSize) {
        this.pendingScanSize = pendingScanSize;
    }

    public long getDeadLetterMaxLength() {
        return deadLetterMaxLength;
    }

    public void setDeadLetterMaxLength(long deadLetterMaxLength) {
        this.deadLetterMaxLength = deadLetterMaxLength;
    }
}
