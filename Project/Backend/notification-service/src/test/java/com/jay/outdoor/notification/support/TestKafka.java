package com.jay.outdoor.notification.support;

import org.testcontainers.kafka.KafkaContainer;

/** One single-node KRaft Kafka (the image of the demo stack) shared by the Kafka integration tests. */
public final class TestKafka {

    // Auto-creation off, as in deploy/event-driven/docker-compose.events.yml: otherwise the first producer
    // metadata request can create events.Registration with ONE partition before TopicProvisioner creates
    // it with three, and the tests that expect three partitions fail (seen on the CI runner).
    public static final KafkaContainer INSTANCE = new KafkaContainer("apache/kafka:4.2.2")
            .withEnv("KAFKA_AUTO_CREATE_TOPICS_ENABLE", "false");

    static {
        INSTANCE.start();
    }

    private TestKafka() {
    }
}
