package kafkaconsumer;

import org.apache.kafka.clients.consumer.ConsumerRecord;

/** Business processing of one record. Throwing means "not processed": do not commit past it. */
@FunctionalInterface
public interface RecordHandler {
    void handle(ConsumerRecord<String, String> record);
}
