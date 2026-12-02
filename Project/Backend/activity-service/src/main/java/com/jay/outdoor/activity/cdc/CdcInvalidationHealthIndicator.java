package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.HealthIndicator;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;

/**
 * Reports the state of the CDC cache-invalidation consumer. INFORMATION ONLY: the status is always
 * UP, so a stopped consumer, a stalled partition or a missing broker never makes the application
 * unready (registrations and reads work without CDC; the L1 TTL and the anti-entropy sweep bound
 * staleness). Operators read the details and the {@code otc.cdc.*} meters.
 */
public class CdcInvalidationHealthIndicator implements HealthIndicator {

    private final KafkaListenerEndpointRegistry endpoints;
    private final ReadCacheProperties properties;
    private final CdcMetrics metrics;

    public CdcInvalidationHealthIndicator(KafkaListenerEndpointRegistry endpoints, ReadCacheProperties properties,
                                          CdcMetrics metrics) {
        this.endpoints = endpoints;
        this.properties = properties;
        this.metrics = metrics;
    }

    @Override
    public Health health() {
        MessageListenerContainer container = endpoints.getListenerContainer(CdcCacheInvalidationConsumer.LISTENER_ID);
        boolean running = container != null && container.isRunning();
        String state = !running ? "STOPPED" : metrics.retrying() ? "RETRYING" : "RUNNING";
        Health.Builder builder = Health.up()
                .withDetail("mode", properties.invalidation().mode().name())
                .withDetail("state", state)
                .withDetail("topic", properties.invalidation().cdc().topic())
                .withDetail("groupId", properties.invalidation().cdc().groupId())
                .withDetail("informationOnly", true);
        metrics.counters().forEach((key, value) -> {
            if (value != null) {
                builder.withDetail(key, value);
            }
        });
        return builder.build();
    }
}
