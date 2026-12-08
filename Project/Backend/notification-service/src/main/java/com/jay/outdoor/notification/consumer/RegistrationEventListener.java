package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.event.EventEnvelope;
import com.jay.outdoor.notification.event.EventParser;
import com.jay.outdoor.notification.event.InvalidEventException;
import com.jay.outdoor.notification.event.UnsupportedSchemaException;
import com.jay.outdoor.notification.lab.FaultInjector;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.kafka.support.Acknowledgment;
import org.springframework.kafka.support.KafkaHeaders;
import org.springframework.messaging.handler.annotation.Header;
import org.springframework.stereotype.Component;

import java.time.Duration;

/**
 * Consumes {@code events.Registration}. The Kafka offset is acknowledged only after the database
 * transaction committed (container ack mode MANUAL_IMMEDIATE, {@link Acknowledgment#acknowledge()}
 * as the last statement). Every exception leaves the offset uncommitted and hands the record to the
 * container's error handler, which retries in place by seeking back to the failed record (so the
 * partition order is preserved; there are deliberately no retry topics) or dead-letters it.
 *
 * <p>Logs carry the event id and offsets; the participant reference is never logged.
 */
@Component
public class RegistrationEventListener {

    public static final String LISTENER_ID = "registration-listener";

    private static final Logger log = LoggerFactory.getLogger(RegistrationEventListener.class);

    private final EventParser parser;
    private final InboxEventProcessor processor;
    private final FaultInjector faults;
    private final ConsumerMetrics metrics;

    public RegistrationEventListener(EventParser parser, InboxEventProcessor processor, FaultInjector faults,
                                     ConsumerMetrics metrics) {
        this.parser = parser;
        this.processor = processor;
        this.faults = faults;
        this.metrics = metrics;
    }

    @KafkaListener(id = LISTENER_ID,
            topics = "${notification.kafka.topic:events.Registration}",
            groupId = "${notification.kafka.group-id:notification-service}",
            concurrency = "${notification.consumer.concurrency:1}",
            autoStartup = "${notification.consumer.auto-startup:true}")
    public void onRecord(ConsumerRecord<String, byte[]> record, Acknowledgment acknowledgment,
                         @Header(name = KafkaHeaders.DELIVERY_ATTEMPT, required = false) Integer deliveryAttempt) {
        if (deliveryAttempt != null && deliveryAttempt > 1) {
            metrics.retry();
        }
        EventEnvelope event;
        try {
            event = parser.parse(record.value());
        } catch (InvalidEventException | UnsupportedSchemaException e) {
            metrics.outcome(ConsumerMetrics.Outcome.INVALID);
            log.warn("Rejected record partition={} offset={}: {}", record.partition(), record.offset(), e.getMessage());
            throw e;
        }

        long startNanos = System.nanoTime();
        ProcessingResult result;
        try {
            faults.beforeProcessing();
            result = processor.process(event);
        } catch (RuntimeException e) {
            metrics.outcome(ConsumerMetrics.Outcome.FAILED);
            log.warn("Processing attempt {} failed for event {} (partition={} offset={}): {}",
                    deliveryAttempt, event.eventId(), record.partition(), record.offset(), e.getClass().getSimpleName());
            throw e;
        } finally {
            metrics.processingDuration(Duration.ofNanos(System.nanoTime() - startNanos));
        }
        log.debug("Event {} {} (partition={} offset={})", event.eventId(),
                result.duplicate() ? "was a duplicate" : "processed", record.partition(), record.offset());

        // The transaction is committed. A crash here loses only the acknowledgment: the record is
        // redelivered after the restart and the inbox turns it into a no-op.
        faults.afterCommit();
        acknowledgment.acknowledge();
    }
}
