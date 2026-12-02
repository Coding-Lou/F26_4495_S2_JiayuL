package com.jay.outdoor.notification.support;

import org.testcontainers.kafka.KafkaContainer;

/** One single-node KRaft Kafka (the image of the demo stack) shared by the Kafka integration tests. */
public final class TestKafka {

    public static final KafkaContainer INSTANCE = new KafkaContainer("apache/kafka:4.2.2");

    static {
        INSTANCE.start();
    }

    private TestKafka() {
    }
}
