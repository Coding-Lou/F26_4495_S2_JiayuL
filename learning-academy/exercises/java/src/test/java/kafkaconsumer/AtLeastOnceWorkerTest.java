package kafkaconsumer;

import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.junit.jupiter.Testcontainers;
import support.Infra;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(180)
class AtLeastOnceWorkerTest {

    private static final Duration POLL = Duration.ofMillis(300);

    /** Thrown by the beforeCommit hook to simulate the process dying before the commit. */
    static final class SimulatedCrash extends RuntimeException {
        SimulatedCrash() {
            super("simulated crash before commit");
        }
    }

    private String bootstrap;
    private String topic;
    private String group;

    @BeforeEach
    void topic() throws Exception {
        bootstrap = Infra.kafka().getBootstrapServers();
        topic = "ex-registrations-" + UUID.randomUUID();
        group = "ex-group-" + UUID.randomUUID();
        try (Admin admin = Admin.create(Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap))) {
            admin.createTopics(List.of(new NewTopic(topic, 3, (short) 1))).all().get();
        }
    }

    private void produce(List<String[]> keyValues) throws Exception {
        Properties p = new Properties();
        p.put(ProducerConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap);
        p.put(ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class.getName());
        p.put(ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, StringSerializer.class.getName());
        try (KafkaProducer<String, String> producer = new KafkaProducer<>(p)) {
            for (String[] kv : keyValues) producer.send(new ProducerRecord<>(topic, kv[0], kv[1])).get();
        }
    }

    private static List<String[]> events(int n) {
        List<String[]> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(new String[]{"registration-" + (i % 4), "event-" + i});
        return out;
    }

    private AtLeastOnceWorker worker(RecordHandler handler, Runnable beforeCommit) {
        Properties props = AtLeastOnceWorker.consumerProperties(bootstrap, group);
        props.put(ConsumerConfig.MAX_POLL_RECORDS_CONFIG, "50");
        return new AtLeastOnceWorker(new KafkaConsumer<>(props), topic, handler, beforeCommit);
    }

    private static void pollUntil(AtLeastOnceWorker w, BooleanSupplier done) {
        long deadline = System.nanoTime() + Duration.ofSeconds(60).toNanos();
        while (!done.getAsBoolean()) {
            assertThat(System.nanoTime()).as("timed out waiting for records").isLessThan(deadline);
            w.pollOnce(POLL);
        }
    }

    private long committedTotal() throws Exception {
        try (Admin admin = Admin.create(Map.of(AdminClientConfig.BOOTSTRAP_SERVERS_CONFIG, bootstrap))) {
            Map<TopicPartition, OffsetAndMetadata> offsets =
                    admin.listConsumerGroupOffsets(group).partitionsToOffsetAndMetadata().get();
            return offsets.values().stream().filter(o -> o != null).mapToLong(OffsetAndMetadata::offset).sum();
        }
    }

    @Test
    void autoCommitIsOffAndANewGroupStartsAtTheBeginning() {
        Properties p = AtLeastOnceWorker.consumerProperties("localhost:9092", "g");
        assertThat(p.getProperty(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG)).isEqualTo("false");
        assertThat(p.getProperty(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG)).isEqualTo("earliest");
    }

    @Test
    void everyRecordIsProcessedAndItsOffsetCommittedAfterwards() throws Exception {
        produce(events(10));
        EffectLog log = new EffectLog();
        try (AtLeastOnceWorker w = worker(r -> log.applyOnce(r.value()), () -> { })) {
            pollUntil(w, () -> log.effects().size() == 10);
        }
        assertThat(log.duplicates()).isZero();
        assertThat(committedTotal()).isEqualTo(10);
    }

    @Test
    void aCrashBeforeTheCommitRedeliversAndTheIdempotentHandlerKeepsOneEffect() throws Exception {
        produce(events(10));
        EffectLog log = new EffectLog();

        AtLeastOnceWorker first = worker(r -> log.applyOnce(r.value()), () -> {
            throw new SimulatedCrash();
        });
        assertThatThrownBy(() -> pollUntil(first, () -> false)).isInstanceOf(SimulatedCrash.class);
        int processedBeforeCrash = log.effects().size();
        assertThat(processedBeforeCrash).isPositive();
        first.close();                                        // the "dead" process: nothing was committed
        assertThat(committedTotal()).isZero();

        try (AtLeastOnceWorker restarted = worker(r -> log.applyOnce(r.value()), () -> { })) {
            pollUntil(restarted, () -> log.effects().size() == 10 && log.duplicates() >= processedBeforeCrash);
        }
        assertThat(log.effects()).hasSize(10).doesNotHaveDuplicates();
        assertThat(log.duplicates()).as("every record handled before the crash came back once").isEqualTo(processedBeforeCrash);
        assertThat(committedTotal()).isEqualTo(10);
    }

    @Test
    void aFailingRecordIsRetriedAndNeverSkippedAndPartitionOrderIsKept() throws Exception {
        // One key -> one partition, so the order of the whole sequence is defined.
        List<String[]> sameKey = new ArrayList<>();
        for (int i = 0; i < 6; i++) sameKey.add(new String[]{"registration-x", "v" + i});
        produce(sameKey);

        List<String> succeeded = new CopyOnWriteArrayList<>();
        Set<String> failedOnce = ConcurrentHashMap.newKeySet();
        try (AtLeastOnceWorker w = worker(r -> {
            if (r.value().equals("v2") && failedOnce.add("v2")) {
                throw new IllegalStateException("transient failure on v2");
            }
            succeeded.add(r.value());
        }, () -> { })) {
            pollUntil(w, () -> succeeded.size() == 6);
        }
        assertThat(failedOnce).containsExactly("v2");
        assertThat(succeeded).containsExactly("v0", "v1", "v2", "v3", "v4", "v5");
        assertThat(committedTotal()).isEqualTo(6);
    }
}
