package kafkaconsumer;

import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.ConsumerRecords;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;

import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;

/**
 * Exercise ex.kafka-consumer: an at-least-once Kafka consumer with manual offset commits.
 *
 * Rules:
 *  - Auto-commit is OFF. An offset is committed only AFTER its record was processed successfully.
 *    (Committed offset = the NEXT offset to read = record.offset() + 1.)
 *  - Records of one partition are processed in order. If a record fails, stop that partition for this
 *    poll, seek back to the failed record's offset so the next poll redelivers it, and do not commit
 *    past it. Other partitions continue.
 *  - Call beforeCommit.run() immediately before commitSync, and only when there is something to commit.
 *    (Tests use it to simulate a crash after processing but before the commit.)
 *  - Duplicates are expected after a crash; the handler is responsible for idempotency.
 */
public final class AtLeastOnceWorker implements AutoCloseable {

    private final Consumer<String, String> consumer;
    private final RecordHandler handler;
    private final Runnable beforeCommit;

    public AtLeastOnceWorker(Consumer<String, String> consumer, String topic, RecordHandler handler,
                             Runnable beforeCommit) {
        this.consumer = consumer;
        this.handler = handler;
        this.beforeCommit = beforeCommit;
        consumer.subscribe(List.of(topic));
    }

    /** Consumer configuration for this worker. */
    public static Properties consumerProperties(String bootstrapServers, String groupId) {
        Properties p = new Properties();
        p.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
        p.put(ConsumerConfig.GROUP_ID_CONFIG, groupId);
        p.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        p.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        // TODO 1: turn auto-commit off (ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG)
        // TODO 2: a brand-new group should start from the beginning (ConsumerConfig.AUTO_OFFSET_RESET_CONFIG)
        return p;
    }

    /**
     * Polls once, processes what arrived, commits the offsets of the records processed successfully.
     *
     * @return the number of records processed successfully in this call
     */
    public int pollOnce(Duration timeout) {
        // TODO 3: ConsumerRecords<String, String> records = consumer.poll(timeout);
        // TODO 4: for each partition (records.partitions()) and each record (records.records(tp)) in order:
        //         handle; remember tp -> new OffsetAndMetadata(offset + 1); on exception seek(tp, offset) and break
        // TODO 5: if anything to commit: beforeCommit.run(); consumer.commitSync(offsets);
        throw new UnsupportedOperationException("TODO: implement pollOnce");
    }

    @Override
    public void close() {
        consumer.close();
    }
}
