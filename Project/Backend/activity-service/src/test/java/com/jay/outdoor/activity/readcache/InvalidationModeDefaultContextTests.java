package com.jay.outdoor.activity.readcache;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationContext;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** With nothing configured the application behaves as before: the relay mode, and no Kafka consumer at all. */
class InvalidationModeDefaultContextTests extends AbstractReadCacheTest {

    @Autowired ApplicationContext context;
    @Autowired ReadCacheProperties properties;
    @Autowired(required = false) KafkaListenerEndpointRegistry listeners;

    @Test
    void theDefaultModeKeepsTheRelayAndCreatesNoCdcConsumer() {
        assertEquals(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY, properties.invalidation().mode());
        assertTrue(context.containsBean("cacheInvalidationRelay"));
        assertTrue(context.containsBean("cacheInvalidationSubscriber"));
        assertTrue(context.containsBean("l1Reconciler"));
        assertFalse(context.containsBean("cdcCacheInvalidationConsumer"));
        assertFalse(context.containsBean("cdcInvalidationHealthIndicator"));
        assertFalse(context.containsBean("cdcDeadLetterKafkaTemplate"));
        assertTrue(listeners == null || listeners.getListenerContainerIds().isEmpty(), "no Kafka listener container exists");
    }
}
