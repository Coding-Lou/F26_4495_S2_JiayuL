package com.jay.outdoor.notification.config;

import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.common.errors.TopicExistsException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;

/**
 * Creates {@code events.Registration} (3 partitions) and its dead-letter topic (1 partition) when they
 * do not exist yet, in a background thread after the application is ready.
 *
 * <p>Deliberately not done with Spring's {@code KafkaAdmin}: that blocks application start-up until the
 * broker answers, so an unavailable Kafka would delay readiness. Here the service starts at once
 * (ADR-8) and the topics are created whenever the broker becomes reachable. An existing topic is never
 * altered. <b>Off by default</b>: a missing property must never create replication-factor-1 topics on
 * a real cluster. Topics are provisioned elsewhere (deploy/event-driven/kafka/create-topics.sh); enable
 * with {@code notification.kafka.create-topics=true} only for a throw-away single-broker setup.
 */
@Component
@ConditionalOnProperty(prefix = "notification.kafka", name = "create-topics", havingValue = "true", matchIfMissing = false)
public class TopicProvisioner {

    private static final Logger log = LoggerFactory.getLogger(TopicProvisioner.class);

    private final KafkaProperties kafkaProperties;
    private final NotificationProperties properties;

    public TopicProvisioner(KafkaProperties kafkaProperties, NotificationProperties properties) {
        this.kafkaProperties = kafkaProperties;
        this.properties = properties;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void startInBackground() {
        Thread thread = new Thread(this::provisionUntilDone, "kafka-topic-provisioner");
        thread.setDaemon(true);
        thread.start();
    }

    void provisionUntilDone() {
        List<NewTopic> topics = List.of(
                new NewTopic(properties.kafka().topic(), properties.kafka().topicPartitions(), (short) 1),
                new NewTopic(properties.kafka().dltTopic(), properties.kafka().dltPartitions(), (short) 1));
        long delayMs = 2_000;
        while (!Thread.currentThread().isInterrupted()) {
            Map<String, Object> adminProps = kafkaProperties.buildAdminProperties();
            adminProps.put("request.timeout.ms", 5_000);
            adminProps.put("default.api.timeout.ms", 10_000);
            try (Admin admin = Admin.create(adminProps)) {
                for (var entry : admin.createTopics(topics).values().entrySet()) {
                    try {
                        entry.getValue().get();
                        log.info("Created Kafka topic {}", entry.getKey());
                    } catch (ExecutionException e) {
                        if (!(e.getCause() instanceof TopicExistsException)) {
                            throw e;
                        }
                    }
                }
                return;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception e) {
                log.warn("Kafka topics not provisioned yet ({}); retrying in {} ms", e.getClass().getSimpleName(), delayMs);
            }
            try {
                Thread.sleep(delayMs);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
            delayMs = Math.min(delayMs * 2, 30_000);
        }
    }
}
