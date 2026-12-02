package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.config.NotificationProperties;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.header.internals.RecordHeader;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Publishes SYNTHETIC registration events straight to {@code events.Registration}: random registration
 * ids, participant references {@code lab-user-<n>}, never real data. Every record carries the
 * {@code x-lab-synthetic: true} header, which is what later allows a dead-lettered copy to be replayed.
 * This is how the duplicate-delivery experiments drive the consumer without the producer service.
 */
@Component
@ConditionalOnProperty(prefix = "notification.perf-lab", name = "enabled", havingValue = "true")
public class SyntheticEventPublisher {

    static final int MAX_EVENTS = 10_000;

    private final KafkaTemplate<String, byte[]> template;
    private final String topic;

    public SyntheticEventPublisher(KafkaTemplate<String, byte[]> template, NotificationProperties properties) {
        this.template = template;
        this.topic = properties.kafka().topic();
    }

    public record Published(List<UUID> eventIds, int physicalRecords) {
    }

    /**
     * Publishes {@code count} distinct confirmation events plus {@code duplicates} extra physical copies of
     * them (copies are spread round-robin over the distinct events, each copy a byte-identical record).
     */
    public Published publishConfirmations(int count, int duplicates, int schemaVersion) {
        if (count < 1 || count > MAX_EVENTS) {
            throw new IllegalArgumentException("count must be between 1 and " + MAX_EVENTS);
        }
        if (duplicates < 0 || duplicates > MAX_EVENTS) {
            throw new IllegalArgumentException("duplicates must be between 0 and " + MAX_EVENTS);
        }
        List<UUID> ids = new ArrayList<>(count);
        List<ProducerRecord<String, byte[]>> records = new ArrayList<>(count + duplicates);
        for (int i = 0; i < count; i++) {
            UUID registrationId = UUID.randomUUID();
            UUID eventId = UUID.randomUUID();
            ids.add(eventId);
            records.add(record(eventId, registrationId, UUID.randomUUID(), "RegistrationConfirmed", 1,
                    "CONFIRMED", "lab-user-" + i, schemaVersion));
        }
        for (int i = 0; i < duplicates; i++) {
            records.add(copyOf(records.get(i % count)));
        }
        send(records);
        return new Published(ids, records.size());
    }

    /**
     * Publishes one event per entry of {@code versions} for ONE registration, in the given order (for
     * example 10, 12, 11, 12, 13). An even version is a cancellation, an odd one a confirmation; each entry
     * has its own event id, so a repeated version is a different event with the same aggregate version.
     */
    public Published publishVersions(UUID registrationId, List<Long> versions) {
        if (versions == null || versions.isEmpty() || versions.size() > 1000) {
            throw new IllegalArgumentException("versions must contain between 1 and 1000 entries");
        }
        UUID registration = registrationId == null ? UUID.randomUUID() : registrationId;
        UUID groupEventId = UUID.randomUUID();
        List<UUID> ids = new ArrayList<>();
        List<ProducerRecord<String, byte[]>> records = new ArrayList<>();
        for (Long version : versions) {
            if (version == null || version < 1) {
                throw new IllegalArgumentException("every version must be at least 1");
            }
            UUID eventId = UUID.randomUUID();
            ids.add(eventId);
            boolean cancelled = version % 2 == 0;
            records.add(record(eventId, registration, groupEventId,
                    cancelled ? "RegistrationCancelled" : "RegistrationConfirmed", version,
                    cancelled ? "CANCELLED" : "CONFIRMED", "lab-user-sequence", 1));
        }
        send(records);
        return new Published(ids, records.size());
    }

    /** One record that is not valid JSON, to exercise the dead-letter path. */
    public void publishPoison(String key) {
        ProducerRecord<String, byte[]> record = new ProducerRecord<>(topic, key,
                "not-json-poison".getBytes(StandardCharsets.UTF_8));
        record.headers().add(new RecordHeader(LabHeaders.SYNTHETIC, "true".getBytes(StandardCharsets.UTF_8)));
        send(List.of(record));
    }

    private ProducerRecord<String, byte[]> record(UUID eventId, UUID registrationId, UUID groupEventId,
                                                  String type, long version, String status, String participant,
                                                  int schemaVersion) {
        String json = "{\"eventId\":\"" + eventId + "\","
                + "\"eventType\":\"" + type + "\","
                + "\"aggregateType\":\"Registration\","
                + "\"aggregateId\":\"" + registrationId + "\","
                + "\"aggregateVersion\":" + version + ","
                + "\"occurredAt\":\"" + Instant.now() + "\","
                + "\"schemaVersion\":" + schemaVersion + ","
                + "\"correlationId\":\"" + UUID.randomUUID() + "\","
                + "\"causationId\":null,"
                + "\"payload\":{\"registrationId\":\"" + registrationId + "\",\"groupEventId\":\"" + groupEventId
                + "\",\"participantRef\":\"" + participant + "\",\"status\":\"" + status + "\"}}";
        ProducerRecord<String, byte[]> record = new ProducerRecord<>(topic, registrationId.toString(),
                json.getBytes(StandardCharsets.UTF_8));
        record.headers().add(header(LabHeaders.SYNTHETIC, "true"));
        record.headers().add(header("eventId", eventId.toString()));
        record.headers().add(header("eventType", type));
        record.headers().add(header("schemaVersion", Integer.toString(schemaVersion)));
        return record;
    }

    private ProducerRecord<String, byte[]> copyOf(ProducerRecord<String, byte[]> original) {
        ProducerRecord<String, byte[]> copy = new ProducerRecord<>(original.topic(), original.key(), original.value());
        original.headers().forEach(copy.headers()::add);
        return copy;
    }

    private static RecordHeader header(String name, String value) {
        return new RecordHeader(name, value.getBytes(StandardCharsets.UTF_8));
    }

    private void send(List<ProducerRecord<String, byte[]>> records) {
        List<CompletableFuture<?>> futures = new ArrayList<>(records.size());
        for (ProducerRecord<String, byte[]> record : records) {
            futures.add(template.send(record));
        }
        for (CompletableFuture<?> future : futures) {
            try {
                future.get(30, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted while publishing", e);
            } catch (ExecutionException | TimeoutException e) {
                throw new IllegalStateException("Publishing to Kafka failed", e);
            }
        }
    }
}
