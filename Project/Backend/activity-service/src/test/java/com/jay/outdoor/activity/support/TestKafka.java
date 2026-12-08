package com.jay.outdoor.activity.support;

import org.testcontainers.kafka.KafkaContainer;
import org.testcontainers.utility.DockerImageName;

/**
 * One Kafka broker (KRaft, single node) shared by the tests that need one. Loading this class starts
 * the container, so only tests that use Kafka reference it; every other test runs without a broker.
 * The image is the one of the event-driven deployment ({@code apache/kafka:4.2.2}).
 */
public final class TestKafka {

    public static final KafkaContainer INSTANCE = new KafkaContainer(DockerImageName.parse("apache/kafka:4.2.2"));

    static {
        INSTANCE.start();
    }

    private TestKafka() {
    }

    public static String bootstrapServers() {
        return INSTANCE.getBootstrapServers();
    }
}
