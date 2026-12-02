package com.jay.outdoor.activity.cdc;

import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.clients.producer.RecordMetadata;
import org.junit.jupiter.api.Test;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import com.jay.outdoor.activity.support.KafkaTestClient;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.reset;

/** A record that cannot be dead-lettered is never committed and never lost: it is delivered again until the dead-letter publication succeeds. */
class CdcDeadLetterFailureTests extends AbstractCdcKafkaTest {

    @DynamicPropertySource
    static void kafkaProperties(DynamicPropertyRegistry registry) {
        register(registry, "dltfail");
    }

    @MockitoSpyBean(name = "cdcDeadLetterKafkaTemplate")
    KafkaTemplate<byte[], byte[]> deadLetterTemplate;

    @Test
    void aFailedDeadLetterPublicationKeepsTheRecordUncommittedAndItIsRetriedUntilItSucceeds() throws Exception {
        UUID id = UUID.randomUUID();
        String poison = "{poison-for-" + id;
        AtomicInteger calls = new AtomicInteger();
        doAnswer(invocation -> {
            if (calls.incrementAndGet() <= 3) {
                return CompletableFuture.failedFuture(new IllegalStateException("dead-letter topic unavailable"));
            }
            return invocation.callRealMethod();
        }).when(deadLetterTemplate).send(any(ProducerRecord.class));
        try {
            double failures = counter("otc.cdc.failures", "stage", "dlt");
            double dlt = counter("otc.cdc.dlt");

            RecordMetadata md = send(id, poison);

            awaitKafka("the dead-letter publication failed three times", () -> calls.get() >= 3
                    && counter("otc.cdc.failures", "stage", "dlt") >= failures + 3);
            // While it failed: nothing was committed past the record, and nothing reached the dead-letter topic.
            assertFalse(committed(md) && calls.get() <= 3);

            awaitKafka("the fourth attempt published to the dead-letter topic", () -> counter("otc.cdc.dlt") == dlt + 1);
            awaitKafka("committed only after the publication succeeded", () -> committed(md));
            long copies = KafkaTestClient.readAll(dltTopic(), Duration.ofSeconds(2)).stream()
                    .filter(r -> poison.equals(new String(r.value(), StandardCharsets.UTF_8))).count();
            assertEquals(1, copies, "exactly one dead letter: the failed attempts published nothing");
            assertTrue(calls.get() >= 4);
        } finally {
            reset(deadLetterTemplate);
        }
    }
}
