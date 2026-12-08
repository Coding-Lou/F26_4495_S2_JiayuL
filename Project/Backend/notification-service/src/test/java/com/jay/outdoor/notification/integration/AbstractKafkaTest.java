package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import com.jay.outdoor.notification.consumer.ConsumerStrategy;
import com.jay.outdoor.notification.consumer.RegistrationEventListener;
import com.jay.outdoor.notification.lab.FaultInjector;
import com.jay.outdoor.notification.lab.FaultMode;
import com.jay.outdoor.notification.lab.LabHeaders;
import com.jay.outdoor.notification.lab.LabStateQueries;
import com.jay.outdoor.notification.support.Eventually;
import com.jay.outdoor.notification.support.TestHalterConfig;
import com.jay.outdoor.notification.support.TestKafka;
import com.jay.outdoor.notification.support.TestPostgres;
import io.micrometer.core.instrument.MeterRegistry;
import org.apache.kafka.clients.admin.AdminClient;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;

/**
 * Real PostgreSQL and a real Kafka broker (apache/kafka:4.2.2). All subclasses share ONE Spring
 * context (identical configuration), so there is exactly one consumer in the group {@code
 * notification-service} for the whole run. Retries are shortened so the failure scenarios finish in
 * seconds; the production defaults are covered by their own tests.
 */
@SpringBootTest(properties = {
        // The test broker has no topic provisioning of its own; production default is false.
        "notification.kafka.create-topics=true",
        "notification.perf-lab.enabled=true",
        "notification.perf-lab.key=test-lab-key",
        "notification.retry.initial-interval=20ms",
        "notification.retry.max-interval=100ms",
        "notification.retry.max-retries=3",
        "notification.retry.permanent-error-retries=0",
        "spring.datasource.hikari.maximum-pool-size=20"
})
@AutoConfigureMockMvc
@Import(TestHalterConfig.class)
abstract class AbstractKafkaTest {

    static final String TOPIC = "events.Registration";
    static final String DLT = "events.Registration.DLT";
    static final String GROUP = "notification-service";

    @DynamicPropertySource
    static void infrastructure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", TestPostgres.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", TestPostgres.INSTANCE::getUsername);
        registry.add("spring.datasource.password", TestPostgres.INSTANCE::getPassword);
        registry.add("spring.kafka.bootstrap-servers", TestKafka.INSTANCE::getBootstrapServers);
    }

    @Autowired KafkaTemplate<String, byte[]> template;
    @Autowired KafkaListenerEndpointRegistry registry;
    @Autowired JdbcTemplate jdbc;
    @Autowired MeterRegistry meters;
    @Autowired FaultInjector faults;
    @Autowired ConsumerStrategy strategy;
    @Autowired LabStateQueries queries;

    private static AdminClient admin;

    @BeforeEach
    void healthyConsumer() {
        // TopicProvisioner works asynchronously (ADR-8) and the test broker cannot auto-create topics,
        // so a test that publishes before provisioning finished would time out on producer metadata.
        Eventually.await("the topics are provisioned", () -> {
            try {
                return admin().describeTopics(List.of(TOPIC, DLT)).allTopicNames()
                        .get(5, java.util.concurrent.TimeUnit.SECONDS).size() == 2;
            } catch (Exception e) {
                return false;
            }
        });
        faults.arm(FaultMode.NONE, 0);
        strategy.set(ConsumerMode.INBOX);
        MessageListenerContainer container = container();
        if (!container.isRunning()) {
            container.start();
        }
        container.resume();
        Eventually.await("the listener container is running", container::isRunning);
    }

    @AfterAll
    static void closeAdmin() {
        if (admin != null) {
            admin.close();
            admin = null;
        }
    }

    MessageListenerContainer container() {
        return registry.getListenerContainer(RegistrationEventListener.LISTENER_ID);
    }

    /** Publishes a record, waits for the broker, and returns its position. */
    RecordMetadata publish(String key, byte[] value, Map<String, String> headers) {
        ProducerRecord<String, byte[]> record = new ProducerRecord<>(TOPIC, key, value);
        headers.forEach((k, v) -> record.headers().add(k, v.getBytes(StandardCharsets.UTF_8)));
        try {
            return template.send(record).get().getRecordMetadata();
        } catch (Exception e) {
            throw new AssertionError("publish failed", e);
        }
    }

    RecordMetadata publish(String key, String json) {
        return publish(key, json.getBytes(StandardCharsets.UTF_8), Map.of(LabHeaders.SYNTHETIC, "true"));
    }

    static synchronized AdminClient admin() {
        if (admin == null) {
            admin = AdminClient.create(Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG,
                    TestKafka.INSTANCE.getBootstrapServers()));
        }
        return admin;
    }

    /** The offset the consumer group will resume from for this partition (next offset to read), or -1. */
    static long committed(String topic, int partition) {
        try {
            Map<TopicPartition, OffsetAndMetadata> offsets = admin().listConsumerGroupOffsets(GROUP)
                    .partitionsToOffsetAndMetadata().get(15, java.util.concurrent.TimeUnit.SECONDS);
            OffsetAndMetadata offset = offsets.get(new TopicPartition(topic, partition));
            return offset == null ? -1 : offset.offset();
        } catch (Exception e) {
            throw new AssertionError("could not read committed offsets", e);
        }
    }

    static boolean acknowledged(RecordMetadata md) {
        return committed(md.topic(), md.partition()) > md.offset();
    }

    /** Every record currently in the dead-letter topic. */
    static List<ConsumerRecord<String, byte[]>> deadLetters() {
        Properties props = new Properties();
        props.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, TestKafka.INSTANCE.getBootstrapServers());
        props.put(ConsumerConfig.GROUP_ID_CONFIG, "test-dlt-reader-" + UUID.randomUUID());
        props.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
        props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
        props.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        props.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, ByteArrayDeserializer.class.getName());
        List<ConsumerRecord<String, byte[]>> all = new ArrayList<>();
        try (KafkaConsumer<String, byte[]> consumer = new KafkaConsumer<>(props)) {
            var partitions = consumer.partitionsFor(DLT, Duration.ofSeconds(10));
            if (partitions == null) {
                return all;
            }
            List<TopicPartition> tps = partitions.stream().map(p -> new TopicPartition(DLT, p.partition())).toList();
            consumer.assign(tps);
            consumer.seekToBeginning(tps);
            var end = consumer.endOffsets(tps);
            long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
            while (System.nanoTime() < deadline
                    && tps.stream().anyMatch(tp -> consumer.position(tp) < end.get(tp))) {
                consumer.poll(Duration.ofMillis(200)).forEach(all::add);
            }
        }
        return all;
    }

    static List<ConsumerRecord<String, byte[]>> deadLettersWithKey(String key) {
        return deadLetters().stream().filter(r -> key.equals(r.key())).toList();
    }

    long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }

    /** Counts inbox rows through a NEW connection, so uncommitted rows of the consumer's transaction are invisible. */
    long committedInboxRowsFor(UUID eventId) {
        try (var connection = java.sql.DriverManager.getConnection(TestPostgres.INSTANCE.getJdbcUrl(),
                TestPostgres.INSTANCE.getUsername(), TestPostgres.INSTANCE.getPassword());
             var statement = connection.prepareStatement("SELECT count(*) FROM inbox_events WHERE event_id = ?")) {
            statement.setObject(1, eventId);
            try (var rs = statement.executeQuery()) {
                rs.next();
                return rs.getLong(1);
            }
        } catch (java.sql.SQLException e) {
            throw new AssertionError(e);
        }
    }

    long inboxRowsFor(UUID eventId) {
        return jdbc.queryForObject("SELECT count(*) FROM inbox_events WHERE event_id = ?", Long.class, eventId);
    }

    long intentsFor(UUID eventId) {
        return jdbc.queryForObject("SELECT count(*) FROM notification_intents WHERE source_event_id = ?", Long.class,
                eventId);
    }

    double counter(String outcome) {
        return meters.counter("otc.consumer.events", "outcome", outcome).count();
    }

    double retries() {
        return meters.counter("otc.consumer.retries").count();
    }
}
