package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.CacheRedisUnavailableException;
import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import com.jay.outdoor.activity.readcache.ReadCacheMetrics;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import com.jay.outdoor.activity.readcache.RedisReadCache;
import io.micrometer.core.instrument.MeterRegistry;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Conditional;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.annotation.EnableKafka;
import org.springframework.kafka.config.ConcurrentKafkaListenerContainerFactory;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.core.DefaultKafkaConsumerFactory;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.listener.ContainerProperties;
import org.springframework.kafka.listener.ConsumerRecordRecoverer;
import org.springframework.kafka.listener.DeadLetterPublishingRecoverer;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.kafka.listener.RetryListener;
import org.springframework.kafka.support.ExponentialBackOffWithMaxRetries;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.ExponentialBackOff;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;

/**
 * Wires the CDC cache-invalidation consumer. Every bean here exists only when
 * {@code activity.read-cache.invalidation.mode} is {@code CDC} or {@code BOTH} (see {@link CdcModeCondition}).
 * In the default {@code OUTBOX_RELAY} mode none of it is created and no Kafka client is ever built.
 *
 * <p>Error handling, by cause (the listener runs with manual acknowledgment, so the offset moves only
 * after a record was applied or recovered):
 * <ul>
 *   <li>{@link CacheRedisUnavailableException}: retried with capped exponential backoff, forever, without
 *       committing; the partition stalls until Redis answers.</li>
 *   <li>{@link InvalidChangeRecordException}: never retried; published to the dead-letter topic, and the
 *       offset is committed only after that publication succeeded. If the dead-letter publication fails,
 *       the record is NOT committed and is delivered again (the failed recovery is counted and logged).</li>
 *   <li>Anything else unexpected: bounded retries, then the dead-letter topic.</li>
 * </ul>
 */
@Configuration
@Conditional(CdcModeCondition.class)
@EnableKafka
public class CdcConsumerConfiguration {

    public static final String CONTAINER_FACTORY = "cdcKafkaListenerContainerFactory";

    private static final Logger log = LoggerFactory.getLogger(CdcConsumerConfiguration.class);

    @Bean
    DebeziumChangeParser debeziumChangeParser() {
        return new DebeziumChangeParser();
    }

    @Bean
    CdcMetrics cdcMetrics(MeterRegistry registry, KafkaListenerEndpointRegistry endpoints) {
        return new CdcMetrics(registry, CdcMetrics.runningOf(endpoints, CdcCacheInvalidationConsumer.LISTENER_ID));
    }

    @Bean
    CdcCacheInvalidationConsumer cdcCacheInvalidationConsumer(DebeziumChangeParser parser, CaffeineEventCache l1,
                                                              RedisReadCache l2, ReadCacheMetrics cacheMetrics,
                                                              CdcMetrics metrics) {
        return new CdcCacheInvalidationConsumer(parser, l1, l2, cacheMetrics, metrics);
    }

    @Bean
    CdcInvalidationHealthIndicator cdcInvalidationHealthIndicator(KafkaListenerEndpointRegistry endpoints,
                                                                  ReadCacheProperties properties, CdcMetrics metrics) {
        return new CdcInvalidationHealthIndicator(endpoints, properties, metrics);
    }

    /** Producer of the dead-letter topic: bytes in, bytes out (the original key and value are copied untouched). */
    @Bean
    KafkaTemplate<byte[], byte[]> cdcDeadLetterKafkaTemplate(KafkaProperties kafkaProperties) {
        Map<String, Object> props = new HashMap<>(kafkaProperties.buildProducerProperties());
        props.put(ProducerConfig.ACKS_CONFIG, "all");
        props.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, true);
        // A dead-letter publication that cannot complete must fail soon so the record is retried.
        props.put(ProducerConfig.MAX_BLOCK_MS_CONFIG, 10_000);
        props.put(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, 10_000);
        props.put(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, 20_000);
        return new KafkaTemplate<>(new DefaultKafkaProducerFactory<>(props, new ByteArraySerializer(), new ByteArraySerializer()));
    }

    @Bean(CONTAINER_FACTORY)
    ConcurrentKafkaListenerContainerFactory<byte[], byte[]> cdcKafkaListenerContainerFactory(
            KafkaProperties kafkaProperties, ReadCacheProperties properties,
            KafkaTemplate<byte[], byte[]> cdcDeadLetterKafkaTemplate, CdcMetrics metrics) {
        ReadCacheProperties.Invalidation.Cdc cdc = properties.invalidation().cdc();

        Map<String, Object> consumer = new HashMap<>(kafkaProperties.buildConsumerProperties());
        consumer.put(ConsumerConfig.GROUP_ID_CONFIG, cdc.groupId());
        consumer.put(ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG, false);
        consumer.put(ConsumerConfig.AUTO_OFFSET_RESET_CONFIG, cdc.autoOffsetReset());
        consumer.put(ConsumerConfig.MAX_POLL_RECORDS_CONFIG, cdc.maxPollRecords());
        // Raw bytes: a malformed or null value never fails inside the client, the parser decides.
        DefaultKafkaConsumerFactory<byte[], byte[]> consumerFactory = new DefaultKafkaConsumerFactory<>(
                consumer, new ByteArrayDeserializer(), new ByteArrayDeserializer());

        ConcurrentKafkaListenerContainerFactory<byte[], byte[]> factory = new ConcurrentKafkaListenerContainerFactory<>();
        factory.setConsumerFactory(consumerFactory);
        factory.setConcurrency(1);
        factory.getContainerProperties().setAckMode(ContainerProperties.AckMode.MANUAL_IMMEDIATE);
        factory.getContainerProperties().setMissingTopicsFatal(false);   // Debezium creates the topic with the first record
        factory.setCommonErrorHandler(errorHandler(cdc, cdcDeadLetterKafkaTemplate, metrics));
        return factory;
    }

    static DefaultErrorHandler errorHandler(ReadCacheProperties.Invalidation.Cdc cdc,
                                            KafkaTemplate<byte[], byte[]> deadLetterTemplate, CdcMetrics metrics) {
        DeadLetterPublishingRecoverer recoverer = new DeadLetterPublishingRecoverer(deadLetterTemplate,
                (record, exception) -> new TopicPartition(cdc.dltTopic(), -1));    // the DLT has one partition: let Kafka choose
        recoverer.setVerifyPartition(false);
        recoverer.setFailIfSendResultIsError(true);                              // a lost dead letter must fail the recovery
        recoverer.setWaitForSendResultTimeout(Duration.ofSeconds(15));
        recoverer.excludeHeader(DeadLetterPublishingRecoverer.HeaderNames.HeadersToAdd.EX_STACKTRACE);

        BackOff redisOutage = redisOutageBackOff(cdc.redisOutage());
        BackOff unexpected = unexpectedBackOff(cdc.retry());

        // A failed dead-letter publication must not become a hot loop: pause, then let the record be delivered again.
        ConsumerRecordRecoverer pausingRecoverer = (record, exception) -> {
            try {
                recoverer.accept(record, exception);
            } catch (RuntimeException e) {
                pause(cdc.dltRetryPause());
                throw e;
            }
        };
        DefaultErrorHandler handler = new DefaultErrorHandler(pausingRecoverer, unexpected);
        handler.setBackOffFunction((record, exception) -> causedBy(exception, CacheRedisUnavailableException.class)
                ? redisOutage : unexpected);
        handler.addNotRetryableExceptions(InvalidChangeRecordException.class);
        handler.setCommitRecovered(true);       // manual ack mode: commit the dead-lettered record's offset after the DLT publish
        handler.setRetryListeners(new RetryListener() {
            @Override
            public void failedDelivery(ConsumerRecord<?, ?> record, Exception ex, int deliveryAttempt) {
                metrics.retry();
                if (deliveryAttempt == 1 || deliveryAttempt % 20 == 0) {
                    log.warn("A CDC record is being retried (attempt {}, cause {}); its offset is not committed",
                            deliveryAttempt, rootName(ex));
                }
            }

            @Override
            public void recovered(ConsumerRecord<?, ?> record, Exception ex) {
                metrics.deadLettered();
                log.error("A CDC record was published to {} and skipped (cause {})", cdc.dltTopic(), rootName(ex));
            }

            @Override
            public void recoveryFailed(ConsumerRecord<?, ?> record, Exception original, Exception failure) {
                metrics.failure("dlt");
                log.error("Publishing a CDC record to {} failed; the record is delivered again (cause {})",
                        cdc.dltTopic(), rootName(failure));
            }
        });
        return handler;
    }

    /** Capped exponential backoff that never stops. */
    static BackOff redisOutageBackOff(ReadCacheProperties.Invalidation.RedisOutage outage) {
        ExponentialBackOff backOff = new ExponentialBackOff(outage.initial().toMillis(), outage.multiplier());
        backOff.setMaxInterval(outage.maxInterval().toMillis());
        return backOff;     // no maxElapsedTime, no maxAttempts: it never returns STOP
    }

    /** Bounded retries for an unexpected failure; afterwards the record goes to the dead-letter topic. */
    static BackOff unexpectedBackOff(ReadCacheProperties.Invalidation.Retry retry) {
        ExponentialBackOffWithMaxRetries backOff = new ExponentialBackOffWithMaxRetries(retry.maxAttempts());
        backOff.setInitialInterval(retry.initial().toMillis());
        backOff.setMultiplier(retry.multiplier());
        backOff.setMaxInterval(retry.maxInterval().toMillis());
        return backOff;
    }

    private static void pause(Duration duration) {
        try {
            Thread.sleep(Math.max(0, duration.toMillis()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static boolean causedBy(Throwable throwable, Class<? extends Throwable> type) {
        for (Throwable t = throwable; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (type.isInstance(t)) {
                return true;
            }
        }
        return false;
    }

    private static String rootName(Throwable throwable) {
        Throwable t = throwable;
        while (t.getCause() != null && t.getCause() != t) {
            t = t.getCause();
        }
        return t.getClass().getSimpleName();
    }
}
