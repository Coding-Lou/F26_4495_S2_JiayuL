package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import com.jay.outdoor.activity.readcache.CacheLabControls;
import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import com.jay.outdoor.activity.readcache.EventDetailCache;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import com.jay.outdoor.activity.readcache.RedisReadCache;
import com.jay.outdoor.activity.support.Eventually;
import com.jay.outdoor.activity.support.KafkaTestClient;
import com.jay.outdoor.activity.support.TestKafka;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.TestPropertySource;

import java.time.Duration;
import java.util.UUID;
import java.util.function.BooleanSupplier;

import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Base of the tests that run the CDC consumer for real: Spring Boot context in mode CDC, a real Kafka
 * broker, real Redis and PostgreSQL. Every subclass names its own topics and consumer group (through
 * {@link #register}) so that two cached application contexts never join the same group.
 */
@TestPropertySource(properties = {
        "activity.read-cache.invalidation.mode=CDC",
        // Fast retries so the tests do not wait for production backoffs.
        "activity.read-cache.invalidation.cdc.redis-outage.initial=100ms",
        "activity.read-cache.invalidation.cdc.redis-outage.max-interval=300ms",
        "activity.read-cache.invalidation.cdc.retry.initial=100ms",
        "activity.read-cache.invalidation.cdc.retry.max-interval=300ms",
        "activity.read-cache.invalidation.cdc.dlt-retry-pause=150ms",
        "spring.kafka.consumer.properties.session.timeout.ms=10000",
})
abstract class AbstractCdcKafkaTest extends AbstractReadCacheTest {

    /** Call from the subclass's own {@code @DynamicPropertySource} method. */
    static void register(DynamicPropertyRegistry registry, String name) {
        registry.add("spring.kafka.bootstrap-servers", TestKafka::bootstrapServers);
        registry.add("activity.read-cache.invalidation.cdc.topic", () -> "otc.test." + name + ".group_events");
        registry.add("activity.read-cache.invalidation.cdc.dlt-topic", () -> "otc.test." + name + ".group_events.DLT");
        registry.add("activity.read-cache.invalidation.cdc.group-id", () -> "cache-invalidation-" + name);
    }

    @Autowired protected ReadCacheProperties cacheProperties;
    @Autowired protected RedisReadCache l2;
    @Autowired protected CaffeineEventCache l1;
    @Autowired protected EventDetailCache cache;
    @Autowired protected CacheLabControls controls;
    @Autowired protected KafkaListenerEndpointRegistry listeners;
    @Autowired protected MeterRegistry meters;

    protected KafkaTestClient kafka;

    protected String topic() {
        return cacheProperties.invalidation().cdc().topic();
    }

    protected String dltTopic() {
        return cacheProperties.invalidation().cdc().dltTopic();
    }

    protected String group() {
        return cacheProperties.invalidation().cdc().groupId();
    }

    @BeforeEach
    void kafkaClient() throws Exception {
        kafka = new KafkaTestClient();
        for (String t : new String[]{topic(), dltTopic()}) {
            try {
                KafkaTestClient.createTopic(t, 1);
            } catch (Exception alreadyThere) {
                // created by an earlier test of this context, or auto-created by the consumer
            }
        }
        controls.clearRedisFault();
        l2.resetCircuit();
        MessageListenerContainer container = container();
        if (!container.isRunning()) {
            container.start();
        }
        await("the CDC consumer is assigned its partition", Duration.ofSeconds(30),
                () -> container().isRunning() && !container().getAssignedPartitions().isEmpty());
    }

    @AfterEach
    void kafkaTeardown() {
        controls.clearRedisFault();
        kafka.close();
    }

    protected MessageListenerContainer container() {
        return listeners.getListenerContainer(CdcCacheInvalidationConsumer.LISTENER_ID);
    }

    protected static String key(UUID id) {
        return "{\"id\":\"" + id + "\"}";
    }

    protected RecordMetadata send(UUID id, String value) throws Exception {
        return kafka.send(topic(), key(id), value);
    }

    protected double counter(String name, String... tags) {
        Counter c = meters.find(name).tags(tags).counter();
        return c == null ? 0 : c.count();
    }

    protected double records(String op, String outcome) {
        return counter("otc.cdc.records", "op", op, "outcome", outcome);
    }

    protected boolean committed(RecordMetadata md) {
        return KafkaTestClient.committedOffset(group(), topic(), md.partition()) >= md.offset() + 1;
    }

    protected static void await(String what, Duration timeout, BooleanSupplier condition) {
        Eventually.await(what, timeout, condition);
    }

    protected static void awaitKafka(String what, BooleanSupplier condition) {
        Eventually.await(what, Duration.ofSeconds(30), condition);
    }

    protected void assertEventually(String what, BooleanSupplier condition) {
        awaitKafka(what, condition);
        assertTrue(condition.getAsBoolean());
    }
}
