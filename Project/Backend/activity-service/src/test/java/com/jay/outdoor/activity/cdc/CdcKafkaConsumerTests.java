package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.ReadCacheStack;
import com.jay.outdoor.activity.support.KafkaTestClient;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.apache.kafka.common.header.Header;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.health.contributor.Health;
import org.springframework.boot.health.contributor.Status;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** The CDC cache consumer against a real broker, Redis and PostgreSQL. */
class CdcKafkaConsumerTests extends AbstractCdcKafkaTest {

    @DynamicPropertySource
    static void kafkaProperties(DynamicPropertyRegistry registry) {
        register(registry, "consumer");
    }

    @Autowired
    CdcInvalidationHealthIndicator health;
    @Autowired
    org.springframework.context.ApplicationContext context;

    private UUID warmEvent(String title) {
        UUID id = newEvent(title).getId();
        cache.get(id);                                           // L1 and L2 now hold revision 1
        assertEquals(1L, l1.get(id).orElseThrow().revision());
        assertEquals(1L, l2.dataRevision(id).orElseThrow());
        return id;
    }

    @Test
    void aMetadataChangeRecordRaisesTheFenceAndClearsL2AndL1AndIsCommittedAfterwards() throws Exception {
        UUID id = warmEvent("kafka-applied");
        double applied = records("u", "applied");

        RecordMetadata md = send(id, DebeziumRecords.updated(id, 1, 2));

        awaitKafka("the fence reached revision 2", () -> l2.fence(id).orElse(0L) == 2L);
        assertTrue(l2.dataRevision(id).isEmpty(), "the older L2 entry was removed");
        assertTrue(l1.get(id).isEmpty(), "the local L1 entry was removed");
        assertEquals(2L, l1.watermark(id));
        awaitKafka("the offset was committed after the effect", () -> committed(md));
        assertEquals(applied + 1, records("u", "applied"));
        assertTrue(counter("otc.cache.invalidation.processed", "source", "cdc") >= 1);
    }

    @Test
    void theOtherReplicasL1IsClearedThroughPubSub() throws Exception {
        UUID id = warmEvent("kafka-pubsub");
        ReadCacheStack otherReplica = stack(cacheProperties, true);       // another JVM: own L1, subscribed to the channel
        awaitKafka("the other replica holds revision 1", () -> otherReplica.cache.get(id).isPresent()
                && otherReplica.l1.get(id).isPresent());

        RecordMetadata md = send(id, DebeziumRecords.updated(id, 1, 2));

        awaitKafka("the other replica's L1 watermark reached 2", () -> otherReplica.l1.watermark(id) == 2L);
        assertTrue(otherReplica.l1.get(id).isEmpty());
        awaitKafka("committed", () -> committed(md));
    }

    @Test
    void anIrrelevantChangeIsSkippedCountedAndCommitted() throws Exception {
        UUID id = warmEvent("kafka-irrelevant");
        double irrelevant = records("u", "irrelevant");
        double published = counter("otc.cache.invalidation.published");

        RecordMetadata md = send(id, DebeziumRecords.seatsOnly(id, 1));

        awaitKafka("committed", () -> committed(md));
        assertEquals(irrelevant + 1, records("u", "irrelevant"));
        assertEquals(1L, l2.fence(id).orElseThrow());
        assertEquals(1L, l1.get(id).orElseThrow().revision());
        assertEquals(1L, l2.dataRevision(id).orElseThrow());
        assertEquals(published, counter("otc.cache.invalidation.published"));
    }

    @Test
    void theDeletionProtocolIsAppliedOverKafka() throws Exception {
        UUID id = warmEvent("kafka-delete");

        RecordMetadata md = send(id, DebeziumRecords.deleted(id, 1));

        awaitKafka("fence at old revision + 1", () -> l2.fence(id).orElse(0L) == 2L);
        assertTrue(l2.dataRevision(id).isEmpty());
        assertTrue(l1.get(id).isEmpty());
        awaitKafka("committed", () -> committed(md));
    }

    @Test
    void aTombstoneIsIgnoredCountedAndCommitted() throws Exception {
        UUID id = UUID.randomUUID();
        double tombstones = records("none", "tombstone");

        RecordMetadata md = kafka.send(topic(), key(id), null);

        awaitKafka("committed", () -> committed(md));
        assertEquals(tombstones + 1, records("none", "tombstone"));
    }

    @Test
    void duplicatesAndReorderedRevisionsEndAtTheHighestAndNeverLowerTheFence() throws Exception {
        UUID id = warmEvent("kafka-reorder");
        RecordMetadata last = null;
        for (long[] step : new long[][]{{9, 10}, {11, 12}, {10, 11}, {11, 12}, {12, 13}, {10, 11}}) {
            last = send(id, DebeziumRecords.updated(id, step[0], step[1]));
        }
        RecordMetadata finalRecord = last;

        awaitKafka("all six records were processed", () -> committed(finalRecord));
        assertEquals(13L, l2.fence(id).orElseThrow());
        assertEquals(13L, l1.watermark(id));
        assertTrue(l1.get(id).isEmpty() && l2.dataRevision(id).isEmpty());
    }

    @Test
    void aPoisonRecordGoesToTheDeadLetterTopicAndDoesNotStallTheRecordsBehindIt() throws Exception {
        UUID id = warmEvent("kafka-poison");
        double dlt = counter("otc.cdc.dlt");
        String poison = "{this is not json";

        RecordMetadata poisonMd = send(id, poison);
        RecordMetadata good = send(id, DebeziumRecords.updated(id, 1, 2));

        awaitKafka("the record behind the poison was applied", () -> l2.fence(id).orElse(0L) == 2L);
        awaitKafka("both committed", () -> committed(good));
        assertTrue(committed(poisonMd));
        assertEquals(dlt + 1, counter("otc.cdc.dlt"));

        List<ConsumerRecord<byte[], byte[]>> dead = KafkaTestClient.readAll(dltTopic(), Duration.ofSeconds(2));
        ConsumerRecord<byte[], byte[]> copy = dead.stream()
                .filter(r -> poison.equals(new String(r.value(), StandardCharsets.UTF_8))).findFirst().orElseThrow();
        assertEquals(key(id), new String(copy.key(), StandardCharsets.UTF_8), "the original key is kept");
        Header originalTopic = copy.headers().lastHeader("kafka_dlt-original-topic");
        assertEquals(topic(), new String(originalTopic.value(), StandardCharsets.UTF_8));
        assertEquals(1, dead.stream().filter(r -> poison.equals(new String(r.value(), StandardCharsets.UTF_8))).count());
        assertTrue(copy.headers().lastHeader("kafka_dlt-exception-stacktrace") == null, "no stack trace is shipped");
    }

    @Test
    void aRecordWithoutTheRevisionOfADeleteGoesToTheDeadLetterTopic() throws Exception {
        UUID id = UUID.randomUUID();
        String noRevision = "{\"before\":{\"id\":\"" + id + "\"},\"after\":null,\"op\":\"d\"}";
        double invalid = records("unknown", "invalid");

        RecordMetadata md = send(id, noRevision);

        awaitKafka("committed after the dead-letter publication", () -> committed(md));
        assertEquals(invalid + 1, records("unknown", "invalid"));
        assertTrue(KafkaTestClient.readAll(dltTopic(), Duration.ofSeconds(2)).stream()
                .anyMatch(r -> noRevision.equals(new String(r.value(), StandardCharsets.UTF_8))));
    }

    @Test
    void whileRedisIsDownTheRecordIsRetriedWithoutCommittingAndAppliedWhenRedisReturns() throws Exception {
        UUID id = warmEvent("kafka-redis-down");
        UUID behind = warmEvent("kafka-behind");
        double retries = counter("otc.cdc.retries");
        ReadCacheStack observer = stack(cacheProperties, false);      // reads Redis directly, unaffected by the simulated fault
        controls.failRedisReads(Duration.ofSeconds(60));

        RecordMetadata stuck = send(id, DebeziumRecords.updated(id, 1, 2));
        RecordMetadata queued = send(behind, DebeziumRecords.updated(behind, 1, 2));

        awaitKafka("the record is being retried", () -> counter("otc.cdc.retries") >= retries + 3);
        assertFalse(committed(stuck), "the offset must not move while the invalidation cannot be applied");
        assertTrue(l1.get(id).isEmpty(), "the local L1 is cleared even though Redis is down");
        Health during = health.health();
        assertEquals(Status.UP, during.getStatus(), "information only: never makes the application unready");
        assertEquals("RETRYING", during.getDetails().get("state"));
        assertTrue(counter("otc.cdc.failures", "stage", "redis") >= 3);
        assertEquals(1L, observer.l2.dataRevision(behind).orElseThrow(), "the partition is stalled: the next record waits");

        controls.clearRedisFault();
        l2.resetCircuit();

        awaitKafka("the stuck record was applied", () -> l2.fence(id).orElse(0L) == 2L);
        awaitKafka("the record behind it was applied after it", () -> l2.fence(behind).orElse(0L) == 2L);
        awaitKafka("committed", () -> committed(queued));
        assertTrue(committed(stuck));
        assertEquals("RUNNING", health.health().getDetails().get("state"));
    }

    @Test
    void aRestartDuringAnOutageRedeliversTheRecordBecauseItsOffsetWasNeverCommitted() throws Exception {
        UUID id = warmEvent("kafka-restart");
        ReadCacheStack observer = stack(cacheProperties, false);
        double retries = counter("otc.cdc.retries");
        controls.failRedisReads(Duration.ofSeconds(60));
        RecordMetadata md = send(id, DebeziumRecords.updated(id, 1, 2));
        awaitKafka("the record is being retried", () -> counter("otc.cdc.retries") >= retries + 2);
        assertFalse(committed(md));

        container().stop();                                       // the instance goes away mid-retry
        assertEquals(Status.UP, health.health().getStatus());
        assertEquals("STOPPED", health.health().getDetails().get("state"));
        assertEquals(1L, observer.l2.fence(id).orElseThrow(), "nothing was applied to Redis while it was down");
        controls.clearRedisFault();
        l2.resetCircuit();
        container().start();                                      // a new consumer resumes from the committed offset

        awaitKafka("redelivered and applied", () -> l2.fence(id).orElse(0L) == 2L);
        awaitKafka("committed after success", () -> committed(md));
        assertEquals("RUNNING", awaitState());
    }

    private String awaitState() {
        awaitKafka("the container is running", () -> container().isRunning());
        return String.valueOf(health.health().getDetails().get("state"));
    }

    @Test
    void theRecoveryPathRunsInCdcModeToo() {
        // The Pub/Sub subscriber and the L1 reconciler are the recovery path of every mode.
        assertTrue(context.containsBean("cacheInvalidationSubscriber"));
        assertTrue(context.containsBean("l1Reconciler"));
        assertTrue(context.containsBean("cdcCacheInvalidationConsumer"));
        assertTrue(context.containsBean("cacheInvalidationRelay"), "the relay bean exists but does not poll in CDC mode");
        assertEquals(1, listeners.getListenerContainerIds().size());
    }

    @Test
    void theRunningGaugeAndTheMetersAreRegistered() {
        assertEquals(1.0, meters.get("otc.cdc.consumer.running").gauge().value());
        assertTrue(meters.find("otc.cdc.processing.duration").timer() != null);
        assertEquals(Status.UP, health.health().getStatus());
        assertEquals("CDC", health.health().getDetails().get("mode"));
    }
}
