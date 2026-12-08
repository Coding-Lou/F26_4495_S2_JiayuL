package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.consumer.DltRecoverer;
import com.jay.outdoor.notification.consumer.InboxEventProcessor;
import com.jay.outdoor.notification.event.EventEnvelope;
import com.jay.outdoor.notification.event.TransientProcessingException;
import com.jay.outdoor.notification.lab.DltReplayService;
import com.jay.outdoor.notification.lab.FaultInjector;
import com.jay.outdoor.notification.lab.FaultMode;
import com.jay.outdoor.notification.lab.SyntheticEventPublisher;
import com.jay.outdoor.notification.support.Eventually;
import com.jay.outdoor.notification.support.Events;
import com.jay.outdoor.notification.support.TestHalterConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.apache.kafka.common.header.Header;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

/** The consumer against a real broker: effects, acknowledgments, redelivery, retries and the dead-letter topic. */
class KafkaConsumerIntegrationTest extends AbstractKafkaTest {

    @MockitoSpyBean FaultInjector spyFaults;
    @MockitoSpyBean DltRecoverer spyDlt;
    @MockitoSpyBean InboxEventProcessor spyProcessor;
    @Autowired SyntheticEventPublisher publisher;
    @Autowired DltReplayService replay;

    @BeforeEach
    void waitUntilTheConsumerIsIdle() {
        // Earlier tests leave committed offsets behind; start from "everything consumed".
        Eventually.await("consumer caught up", () -> {
            var end = admin().listOffsets(Map.of(new org.apache.kafka.common.TopicPartition(TOPIC, 0),
                    org.apache.kafka.clients.admin.OffsetSpec.latest(),
                    new org.apache.kafka.common.TopicPartition(TOPIC, 1), org.apache.kafka.clients.admin.OffsetSpec.latest(),
                    new org.apache.kafka.common.TopicPartition(TOPIC, 2), org.apache.kafka.clients.admin.OffsetSpec.latest()))
                    .all();
            try {
                // Bounded: an unreachable broker must fail this wait, not block the test run forever.
                return end.get(5, java.util.concurrent.TimeUnit.SECONDS).entrySet().stream()
                        .allMatch(en -> en.getValue().offset() == 0 || committed(TOPIC, en.getKey().partition()) >= en.getValue().offset());
            } catch (Exception e) {
                return false;
            }
        });
    }

    private EventEnvelope newEvent() {
        return Events.confirmed(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), 1);
    }

    private RecordMetadata publish(EventEnvelope e) {
        return publish(e.aggregateId().toString(), Events.json(e));
    }

    @Test
    void aPublishedEventIsProcessedEndToEndAndAcknowledgedAfterwards() {
        EventEnvelope e = newEvent();
        double processedBefore = counter("processed");

        RecordMetadata md = publish(e);

        Eventually.await("inbox row", () -> inboxRowsFor(e.eventId()) == 1);
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT status FROM registration_projection WHERE registration_id = ?",
                String.class, e.aggregateId())).isEqualTo("CONFIRMED");
        Eventually.await("offset committed", () -> acknowledged(md));
        assertThat(counter("processed") - processedBefore).isEqualTo(1.0);
        assertThat(meters.counter("otc.consumer.effects.committed", "effect", "intent").count()).isPositive();
        assertThat(meters.find("otc.consumer.lag.commit_to_effect").timer()).isNotNull();
        assertThat(meters.find("otc.consumer.processing.duration").timer().count()).isPositive();
        assertThat(meters.getMeters().stream().anyMatch(m -> m.getId().getName().startsWith("kafka.consumer")))
                .as("Kafka client metrics are bound to Micrometer").isTrue();
        assertThat(meters.find("otc.consumer.rebalances").counters()).isNotEmpty();
    }

    @Test
    void theOffsetIsCommittedOnlyAfterTheTransactionAndNotBeforeIt() throws Exception {
        EventEnvelope e = newEvent();
        CompletableFuture<RecordMetadata> position = new CompletableFuture<>();
        AtomicInteger beforeCommitCalls = new AtomicInteger();
        AtomicReference<String> insideTransaction = new AtomicReference<>();
        AtomicReference<String> afterCommit = new AtomicReference<>();

        doAnswer(inv -> {
            if (beforeCommitCalls.incrementAndGet() == 1) {
                RecordMetadata md = position.get(10, TimeUnit.SECONDS);
                // Statements ran, nothing committed: another connection sees no row, the offset is untouched.
                insideTransaction.set("inbox=" + committedInboxRowsFor(e.eventId()) + ",acknowledged=" + acknowledged(md));
                throw new TransientProcessingException("forced failure inside the transaction");
            }
            return inv.callRealMethod();
        }).when(spyFaults).beforeCommit();
        doAnswer(inv -> {
            RecordMetadata md = position.get(10, TimeUnit.SECONDS);
            // Committed, not yet acknowledged.
            afterCommit.compareAndSet(null, "inbox=" + committedInboxRowsFor(e.eventId()) + ",acknowledged=" + acknowledged(md));
            return inv.callRealMethod();
        }).when(spyFaults).afterCommit();

        double retriesBefore = retries();
        double dltBefore = counter("dlt");
        RecordMetadata md = publish(e);
        position.complete(md);

        Eventually.await("record processed after the redelivery", () -> inboxRowsFor(e.eventId()) == 1);
        Eventually.await("offset committed", () -> acknowledged(md));
        assertThat(insideTransaction.get()).isEqualTo("inbox=0,acknowledged=false");
        assertThat(afterCommit.get()).isEqualTo("inbox=1,acknowledged=false");
        assertThat(beforeCommitCalls.get()).isEqualTo(2);
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
        assertThat(retries() - retriesBefore).isEqualTo(1.0);
        assertThat(counter("dlt") - dltBefore).isZero();
    }

    @Test
    void tenPhysicalCopiesOfOneRecordProduceOneEffectAndNineCountedDuplicates() {
        double processed = counter("processed");
        double duplicates = counter("duplicate");

        SyntheticEventPublisher.Published published = publisher.publishConfirmations(1, 9, 1);
        UUID eventId = published.eventIds().get(0);

        assertThat(published.physicalRecords()).isEqualTo(10);
        Eventually.await("ten deliveries seen", () -> counter("duplicate") - duplicates >= 9);
        assertThat(counter("processed") - processed).isEqualTo(1.0);
        assertThat(inboxRowsFor(eventId)).isEqualTo(1);
        assertThat(intentsFor(eventId)).isEqualTo(1);
    }

    @Test
    void commitSucceededButTheAcknowledgmentWasLostThenRestartGivesExactlyOneEffect() {
        EventEnvelope e = newEvent();
        double processed = counter("processed");
        double duplicates = counter("duplicate");
        int halts = TestHalterConfig.HALTS.get();
        faults.arm(FaultMode.CRASH_AFTER_COMMIT, 1);

        RecordMetadata md = publish(e);

        Eventually.await("the simulated crash after the commit", () -> TestHalterConfig.HALTS.get() == halts + 1);
        Eventually.await("the effect is committed", () -> inboxRowsFor(e.eventId()) == 1);
        Eventually.await("the consumer died", () -> !container().isRunning());
        assertThat(acknowledged(md)).as("the acknowledgment never happened").isFalse();

        container().start();   // the restart: the record is redelivered

        Eventually.await("redelivered and acknowledged", () -> acknowledged(md));
        assertThat(inboxRowsFor(e.eventId())).isEqualTo(1);
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
        assertThat(counter("processed") - processed).isEqualTo(1.0);
        assertThat(counter("duplicate") - duplicates).isEqualTo(1.0);
    }

    @Test
    void aCrashBeforeTheCommitLeavesNothingAndTheRestartAppliesTheEventOnce() {
        EventEnvelope e = newEvent();
        int halts = TestHalterConfig.HALTS.get();
        faults.arm(FaultMode.CRASH_BEFORE_COMMIT, 1);

        RecordMetadata md = publish(e);

        Eventually.await("the simulated crash before the commit", () -> TestHalterConfig.HALTS.get() == halts + 1);
        Eventually.await("the consumer died", () -> !container().isRunning());
        assertThat(inboxRowsFor(e.eventId())).as("transaction aborted").isZero();
        assertThat(intentsFor(e.eventId())).isZero();
        assertThat(acknowledged(md)).isFalse();

        container().start();

        Eventually.await("applied after the restart", () -> inboxRowsFor(e.eventId()) == 1 && acknowledged(md));
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
    }

    @Test
    void transientErrorsAreRetriedUntilTheRecordSucceeds() {
        EventEnvelope e = newEvent();
        double failed = counter("failed");
        double retries = retries();
        double dlt = counter("dlt");
        faults.arm(FaultMode.TRANSIENT_ERROR, 3);

        RecordMetadata md = publish(e);

        Eventually.await("processed after three failures", () -> inboxRowsFor(e.eventId()) == 1 && acknowledged(md));
        assertThat(counter("failed") - failed).isEqualTo(3.0);
        assertThat(retries() - retries).isEqualTo(3.0);
        assertThat(counter("dlt") - dlt).isZero();
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
    }

    @Test
    void aDatabaseOutageIsRetriedBeyondTheBoundedRetriesAndNeverDropped() {
        EventEnvelope e = newEvent();
        double dlt = counter("dlt");
        AtomicInteger outages = new AtomicInteger();
        // max-retries is 3; an outage of 6 attempts must still not dead-letter the record.
        doAnswer(inv -> {
            if (outages.incrementAndGet() <= 6) {
                throw new CannotGetJdbcConnectionException("database unavailable");
            }
            return inv.callRealMethod();
        }).when(spyProcessor).process(any());

        RecordMetadata md = publish(e);

        Eventually.await("processed once the database is back", () -> inboxRowsFor(e.eventId()) == 1 && acknowledged(md));
        assertThat(outages.get()).isEqualTo(7);
        assertThat(counter("dlt") - dlt).as("an outage never dead-letters").isZero();
    }

    @Test
    void aSlowButAliveDatabaseTimeoutIsRetriedBeyondTheBoundedRetriesAndNeverDeadLettered() {
        EventEnvelope e = newEvent();
        double dlt = counter("dlt");
        AtomicInteger timeouts = new AtomicInteger();
        // max-retries is 3; six consecutive query timeouts must still not dead-letter a good event.
        doAnswer(inv -> {
            if (timeouts.incrementAndGet() <= 6) {
                throw new org.springframework.dao.QueryTimeoutException("statement timeout");
            }
            return inv.callRealMethod();
        }).when(spyProcessor).process(any());

        RecordMetadata md = publish(e);

        Eventually.await("processed once the database answers again", () -> inboxRowsFor(e.eventId()) == 1 && acknowledged(md));
        assertThat(timeouts.get()).isEqualTo(7);
        assertThat(counter("dlt") - dlt).as("a timeout never dead-letters").isZero();
        assertThat(deadLettersWithKey(e.aggregateId().toString())).isEmpty();
    }

    @Test
    void aPoisonRecordGoesToTheDeadLetterTopicWithItsOriginalKeyAndBytes() {
        String key = "poison-" + UUID.randomUUID();
        byte[] garbage = new byte[]{'{', 'n', 'o', 't', (byte) 0xff, (byte) 0xfe, ' ', 'j', 's', 'o', 'n'};
        double invalid = counter("invalid");
        double dlt = counter("dlt");
        double retriesBefore = retries();

        RecordMetadata md = publish(key, garbage, Map.of());

        Eventually.await("dead-lettered", () -> deadLettersWithKey(key).size() == 1);
        ConsumerRecord<String, byte[]> dead = deadLettersWithKey(key).get(0);
        assertThat(dead.value()).isEqualTo(garbage);
        assertThat(new String(dead.headers().lastHeader("kafka_dlt-original-topic").value(), StandardCharsets.UTF_8))
                .isEqualTo(TOPIC);
        assertThat(dead.headers().lastHeader("kafka_dlt-exception-fqcn")).isNotNull();
        assertThat(dead.headers().lastHeader("kafka_dlt-exception-stacktrace")).as("no stack trace header").isNull();
        Eventually.await("the source offset is committed after the dead-lettering", () -> acknowledged(md));
        assertThat(counter("invalid") - invalid).isEqualTo(1.0);
        assertThat(counter("dlt") - dlt).isEqualTo(1.0);
        assertThat(retries() - retriesBefore).as("a non-retryable record is not retried").isZero();
    }

    @Test
    void anUnsupportedSchemaVersionAndAMissingFieldAreDeadLetteredWithoutRetry() {
        EventEnvelope e = newEvent();
        String v99 = Events.json(e).replace("\"schemaVersion\":1", "\"schemaVersion\":99");
        String missing = Events.json(e).replace("\"eventId\"", "\"eventIdX\"");
        String keyA = "v99-" + UUID.randomUUID();
        String keyB = "missing-" + UUID.randomUUID();
        double retries = retries();

        RecordMetadata mdA = publish(keyA, v99);
        RecordMetadata mdB = publish(keyB, missing);

        Eventually.await("both dead-lettered", () -> deadLettersWithKey(keyA).size() == 1
                && deadLettersWithKey(keyB).size() == 1);
        assertThat(new String(deadLettersWithKey(keyA).get(0).value(), StandardCharsets.UTF_8)).isEqualTo(v99);
        Eventually.await("offsets committed", () -> acknowledged(mdA) && acknowledged(mdB));
        assertThat(inboxRowsFor(e.eventId())).isZero();
        assertThat(retries() - retries).isZero();
    }

    @Test
    void aFailedDeadLetterPublicationDoesNotLoseOrCommitTheRecord() throws Exception {
        String key = "dlt-down-" + UUID.randomUUID();
        CompletableFuture<RecordMetadata> position = new CompletableFuture<>();
        AtomicInteger calls = new AtomicInteger();
        AtomicReference<Boolean> acknowledgedWhileDown = new AtomicReference<>();
        doAnswer(inv -> {
            if (calls.incrementAndGet() == 1) {
                acknowledgedWhileDown.set(acknowledged(position.get(10, TimeUnit.SECONDS)));
                throw new IllegalStateException("dead-letter topic unavailable");
            }
            return inv.callRealMethod();
        }).when(spyDlt).accept(any(), any());

        RecordMetadata md = publish(key, "poison".getBytes(StandardCharsets.UTF_8), Map.of());
        position.complete(md);

        Eventually.await("dead-lettered after the second attempt", () -> deadLettersWithKey(key).size() == 1);
        Eventually.await("offset committed afterwards", () -> acknowledged(md));
        assertThat(calls.get()).isGreaterThanOrEqualTo(2);
        assertThat(acknowledgedWhileDown.get()).as("not committed while the dead-letter publication failed").isFalse();
        assertThat(deadLettersWithKey(key)).hasSize(1);
    }

    @Test
    void aBusinessPermanentFailureIsDeadLetteredAndASyntheticOneCanBeReplayed() {
        SyntheticEventPublisher.Published published = null;
        double dlt = counter("dlt");
        faults.arm(FaultMode.PERMANENT_ERROR, 1);

        published = publisher.publishConfirmations(1, 0, 1);
        UUID eventId = published.eventIds().get(0);

        Eventually.await("dead-lettered", () -> counter("dlt") - dlt == 1.0);
        assertThat(inboxRowsFor(eventId)).isZero();
        List<ConsumerRecord<String, byte[]>> dead = deadLetters().stream()
                .filter(r -> new String(r.value(), StandardCharsets.UTF_8).contains(eventId.toString())).toList();
        assertThat(dead).hasSize(1);
        Header synthetic = dead.get(0).headers().lastHeader("x-lab-synthetic");
        assertThat(synthetic).as("the lab marker survives dead-lettering").isNotNull();

        // The fault is used up: replay puts the original record back and it now succeeds.
        replay.replay(dead.get(0).partition(), dead.get(0).offset());

        Eventually.await("replayed record processed", () -> inboxRowsFor(eventId) == 1);
        assertThat(intentsFor(eventId)).isEqualTo(1);
        // Replaying again is harmless: the inbox recognises the event.
        double duplicates = counter("duplicate");
        replay.replay(dead.get(0).partition(), dead.get(0).offset());
        Eventually.await("second replay recognised", () -> counter("duplicate") - duplicates == 1.0);
        assertThat(intentsFor(eventId)).isEqualTo(1);
    }

    @Test
    void aRecordThatIsNotMarkedSyntheticCannotBeReplayed() {
        String key = "real-looking-" + UUID.randomUUID();
        publish(key, "poison".getBytes(StandardCharsets.UTF_8), Map.of());
        Eventually.await("dead-lettered", () -> deadLettersWithKey(key).size() == 1);
        ConsumerRecord<String, byte[]> dead = deadLettersWithKey(key).get(0);

        assertThatThrownBy(() -> replay.replay(dead.partition(), dead.offset()))
                .isInstanceOf(DltReplayService.ReplayRefusedException.class).hasMessageContaining("synthetic");
        assertThatThrownBy(() -> replay.replay(0, 999_999))
                .isInstanceOf(DltReplayService.ReplayRefusedException.class);
        assertThatThrownBy(() -> replay.replay(7, 0))
                .isInstanceOf(DltReplayService.ReplayRefusedException.class);
        assertThatThrownBy(() -> replay.replay(-1, 0))
                .isInstanceOf(DltReplayService.ReplayRefusedException.class);
    }

    @Test
    void eventsOfOneRegistrationAreOrderedByPartitionAndGuardedByVersion() {
        UUID registration = UUID.randomUUID();
        // The events of one registration share a partition (key = registration id); the version guard
        // makes the final state independent of the arrival order.
        SyntheticEventPublisher.Published published = publisher.publishVersions(registration, List.of(10L, 12L, 11L, 12L, 13L));
        Eventually.await("all five applied", () -> published.eventIds().stream().allMatch(id -> inboxRowsFor(id) == 1));
        assertThat(jdbc.queryForObject("SELECT status || ':' || aggregate_version FROM registration_projection "
                + "WHERE registration_id = ?", String.class, registration)).isEqualTo("CONFIRMED:13");

        UUID other = UUID.randomUUID();
        SyntheticEventPublisher.Published reversed = publisher.publishVersions(other, List.of(2L, 1L));
        Eventually.await("both applied", () -> reversed.eventIds().stream().allMatch(id -> inboxRowsFor(id) == 1));
        assertThat(jdbc.queryForObject("SELECT status || ':' || aggregate_version FROM registration_projection "
                + "WHERE registration_id = ?", String.class, other)).isEqualTo("CANCELLED:2");
    }

    @Test
    void anAdditiveSchemaVersion2EventIsProcessedLikeVersion1() {
        EventEnvelope e = newEvent();
        String v2 = Events.json(e).replace("\"schemaVersion\":1", "\"schemaVersion\":2")
                .replace("\"causationId\":null", "\"causationId\":null,\"extraField\":{\"x\":1}");
        RecordMetadata md = publish(e.aggregateId().toString(), v2);

        Eventually.await("processed", () -> inboxRowsFor(e.eventId()) == 1 && acknowledged(md));
        assertThat(intentsFor(e.eventId())).isEqualTo(1);
    }
}
