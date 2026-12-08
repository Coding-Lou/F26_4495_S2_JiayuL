package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.config.NotificationProperties;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.ConsumerRecords;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.header.Header;
import org.apache.kafka.common.header.internals.RecordHeader;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Controlled replay of ONE dead-lettered record back to {@code events.Registration}, for SYNTHETIC lab
 * events only. The record is addressed by partition and offset of the dead-letter topic (nothing else
 * can be named, so no other topic can be read); it is replayed only when it carries the
 * {@code x-lab-synthetic: true} header. Nothing is ever replayed automatically and nothing real can be
 * replayed through this method.
 *
 * <p>The replayed record keeps the original key and value bytes and the lab marker; the dead-letter
 * exception headers are dropped. Replay is at-least-once like every other delivery: the inbox makes a
 * second replay of an already processed event harmless.
 */
@Service
@ConditionalOnProperty(prefix = "notification.perf-lab", name = "enabled", havingValue = "true")
public class DltReplayService {

    private final KafkaTemplate<String, byte[]> template;
    private final KafkaProperties kafkaProperties;
    private final String topic;
    private final String dltTopic;

    public DltReplayService(KafkaTemplate<String, byte[]> template, KafkaProperties kafkaProperties,
                            NotificationProperties properties) {
        this.template = template;
        this.kafkaProperties = kafkaProperties;
        this.topic = properties.kafka().topic();
        this.dltTopic = properties.kafka().dltTopic();
    }

    /** Raised when the requested record is missing or may not be replayed. */
    public static class ReplayRefusedException extends RuntimeException {
        public ReplayRefusedException(String message) {
            super(message);
        }
    }

    public String replay(int partition, long offset) {
        if (partition < 0 || offset < 0) {
            throw new ReplayRefusedException("partition and offset must not be negative");
        }
        ConsumerRecord<String, byte[]> original = fetch(partition, offset);
        Header marker = original.headers().lastHeader(LabHeaders.SYNTHETIC);
        if (marker == null || !"true".equals(new String(marker.value(), StandardCharsets.UTF_8))) {
            throw new ReplayRefusedException("The record is not marked as a synthetic lab event");
        }
        ProducerRecord<String, byte[]> replay = new ProducerRecord<>(topic, original.key(), original.value());
        replay.headers().add(new RecordHeader(LabHeaders.SYNTHETIC, "true".getBytes(StandardCharsets.UTF_8)));
        String source = dltTopic + "-" + partition + "@" + offset;
        replay.headers().add(new RecordHeader(LabHeaders.REPLAYED_FROM, source.getBytes(StandardCharsets.UTF_8)));
        try {
            template.send(replay).get(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while replaying", e);
        } catch (ExecutionException | TimeoutException e) {
            throw new IllegalStateException("Replay publication failed", e);
        }
        return source;
    }

    private ConsumerRecord<String, byte[]> fetch(int partition, long offset) {
        Map<String, Object> props = kafkaProperties.buildConsumerProperties();
        props.remove(ConsumerConfig.GROUP_ID_CONFIG);
        props.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
        props.put(ConsumerConfig.CLIENT_ID_CONFIG, "notification-dlt-replay");
        props.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class);
        props.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, ByteArrayDeserializer.class);
        try (KafkaConsumer<String, byte[]> consumer = new KafkaConsumer<>(props)) {
            if (consumer.partitionsFor(dltTopic, Duration.ofSeconds(10)) == null
                    || consumer.partitionsFor(dltTopic).stream().noneMatch(p -> p.partition() == partition)) {
                throw new ReplayRefusedException("The dead-letter topic has no such partition");
            }
            TopicPartition tp = new TopicPartition(dltTopic, partition);
            consumer.assign(List.of(tp));
            Long end = consumer.endOffsets(List.of(tp)).get(tp);
            if (end == null || offset >= end) {
                throw new ReplayRefusedException("No dead-letter record at that offset");
            }
            consumer.seek(tp, offset);
            long deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
            while (System.nanoTime() < deadline) {
                ConsumerRecords<String, byte[]> polled = consumer.poll(Duration.ofMillis(500));
                for (ConsumerRecord<String, byte[]> record : polled.records(tp)) {
                    if (record.offset() == offset) {
                        return record;
                    }
                }
            }
        }
        throw new ReplayRefusedException("The dead-letter record could not be read");
    }
}
