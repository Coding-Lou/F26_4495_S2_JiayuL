package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.NotificationProperties;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.common.TopicPartition;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.kafka.core.KafkaOperations;
import org.springframework.kafka.listener.ConsumerRecordRecoverer;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.stereotype.Component;

import java.time.Duration;

/**
 * Publishes a record the consumer gave up on to {@code <topic>.DLT}, keeping the original key, value
 * bytes and headers (the original topic, partition and offset and the exception class are added as
 * headers by the underlying recoverer).
 *
 * <p>The dead-letter topic has one partition, so the destination partition is left to the
 * partitioner (hash of the key) instead of mirroring the source partition number.
 *
 * <p>If the publication itself fails, this method throws. The error handler then treats the record
 * as not recovered, never commits its offset and delivers it again, so a record is never lost
 * silently because the dead-letter topic was unavailable. The publisher waits for the broker
 * acknowledgment of the dead-letter record before the offset of the source record may advance.
 */
@Component
public class DltRecoverer implements ConsumerRecordRecoverer {

    private static final Logger log = LoggerFactory.getLogger(DltRecoverer.class);

    private final DeadLetterPublishingRecoverer delegate;
    private final ConsumerMetrics metrics;

    public DltRecoverer(KafkaOperations<String, byte[]> template, NotificationProperties properties,
                        ConsumerMetrics metrics) {
        String dltTopic = properties.kafka().dltTopic();
        this.delegate = new DeadLetterPublishingRecoverer(template,
                (record, exception) -> new TopicPartition(dltTopic, -1));
        this.delegate.setFailIfSendResultIsError(true);
        this.delegate.setWaitForSendResultTimeout(Duration.ofSeconds(30));
        // Keep the exception class and message headers but not the stack trace: it bloats every
        // dead-letter record and can leak internals to whoever reads the topic.
        this.delegate.excludeHeader(DeadLetterPublishingRecoverer.HeaderNames.HeadersToAdd.EX_STACKTRACE);
        this.metrics = metrics;
    }

    @Override
    public void accept(ConsumerRecord<?, ?> record, Exception exception) {
        delegate.accept(record, exception);
        metrics.outcome(ConsumerMetrics.Outcome.DLT);
        log.error("Record dead-lettered: source partition={} offset={} reason={}", record.partition(),
                record.offset(), rootCause(exception).getClass().getSimpleName());
    }

    private static Throwable rootCause(Throwable t) {
        Throwable current = t;
        while (current.getCause() != null && current.getCause() != current) {
            current = current.getCause();
        }
        return current;
    }
}
