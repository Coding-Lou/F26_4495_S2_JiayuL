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

/** Reference solution for ex.kafka-consumer (simplified teaching code). */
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

    public static Properties consumerProperties(String bootstrapServers, String groupId) {
        Properties p = new Properties();
        p.put(ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrapServers);
        p.put(ConsumerConfig.GROUP_ID_CONFIG, groupId);
        p.put(ConsumerConfig.KEY_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        p.put(ConsumerConfig.VALUE_DESERIALIZER_CLASS_CONFIG, StringDeserializer.class.getName());
        p.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, "false");
        p.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, "earliest");
        return p;
    }

    public int pollOnce(Duration timeout) {
        ConsumerRecords<String, String> records = consumer.poll(timeout);
        Map<TopicPartition, OffsetAndMetadata> toCommit = new HashMap<>();
        int processed = 0;
        for (TopicPartition tp : records.partitions()) {
            for (ConsumerRecord<String, String> r : records.records(tp)) {
                try {
                    handler.handle(r);
                } catch (RuntimeException failed) {
                    consumer.seek(tp, r.offset());   // redeliver this record on the next poll
                    break;                           // keep per-partition order: do not skip ahead
                }
                toCommit.put(tp, new OffsetAndMetadata(r.offset() + 1));
                processed++;
            }
        }
        if (!toCommit.isEmpty()) {
            beforeCommit.run();
            consumer.commitSync(toCommit);           // commit AFTER the work: at-least-once
        }
        return processed;
    }

    @Override
    public void close() {
        consumer.close();
    }
}
