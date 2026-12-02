package com.jay.outdoor.notification.config;

import com.jay.outdoor.notification.consumer.ConsumerMetrics;
import com.jay.outdoor.notification.consumer.DltRecoverer;
import com.jay.outdoor.notification.consumer.FailureClassifier;
import com.jay.outdoor.notification.event.InvalidEventException;
import com.jay.outdoor.notification.event.UnsupportedSchemaException;
import com.jay.outdoor.notification.lab.ProcessHalter;
import io.micrometer.core.instrument.MeterRegistry;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.serialization.ByteArraySerializer;
import org.apache.kafka.common.serialization.StringSerializer;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.kafka.config.ContainerCustomizer;
import org.springframework.kafka.listener.ConcurrentMessageListenerContainer;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.kafka.core.MicrometerProducerListener;
import org.springframework.kafka.core.ProducerFactory;
import org.springframework.kafka.listener.DefaultErrorHandler;
import org.springframework.util.backoff.BackOff;
import org.springframework.util.backoff.ExponentialBackOff;
import org.springframework.util.backoff.FixedBackOff;

import java.util.Map;

/**
 * Kafka wiring that Spring Boot's auto-configuration does not decide for us: the error handler
 * (retry, backoff, dead-letter) and the byte-oriented producer used for dead-lettering and the lab.
 * Spring Boot picks the {@link DefaultErrorHandler} and the rebalance listener up for the listener
 * container factory.
 */
@Configuration
public class KafkaConsumerConfig {

    @Bean
    ProcessHalter processHalter() {
        return ProcessHalter.RUNTIME;
    }

    /**
     * The one producer of this service. Values are bytes so a poison record is dead-lettered
     * byte-for-byte; the lab publisher converts its JSON text itself.
     */
    @Bean
    ProducerFactory<String, byte[]> notificationProducerFactory(KafkaProperties kafkaProperties,
                                                                 MeterRegistry meterRegistry) {
        Map<String, Object> props = kafkaProperties.buildProducerProperties();
        props.put(ProducerConfig.KEY_SERIALIZER_CLASS_CONFIG, StringSerializer.class);
        props.put(ProducerConfig.VALUE_SERIALIZER_CLASS_CONFIG, ByteArraySerializer.class);
        props.put(ProducerConfig.ACKS_CONFIG, "all");
        props.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, true);
        // A dead-letter or lab publication must fail fast enough for the error handler to react.
        props.putIfAbsent(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, 30_000);
        props.putIfAbsent(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, 10_000);
        props.putIfAbsent(ProducerConfig.MAX_BLOCK_MS_CONFIG, 10_000);
        DefaultKafkaProducerFactory<String, byte[]> factory = new DefaultKafkaProducerFactory<>(props);
        factory.addListener(new MicrometerProducerListener<>(meterRegistry));
        return factory;
    }

    @Bean
    KafkaTemplate<String, byte[]> notificationKafkaTemplate(ProducerFactory<String, byte[]> notificationProducerFactory) {
        return new KafkaTemplate<>(notificationProducerFactory);
    }

    /**
     * Retry in place, never through retry topics. {@link DefaultErrorHandler} seeks the consumer back
     * to the failed record and redelivers it after the backoff, so the records of a partition are
     * still processed in order and the offset only advances past the record once it succeeded or was
     * dead-lettered. (Retry topics would reorder events of one registration, which the aggregate
     * version guard would have to repair.)
     *
     * <ul>
     *   <li>unparsable and unsupported events: never retried, straight to the dead-letter topic;</li>
     *   <li>database unreachable or slow-but-alive (query timeout, transaction timeout, lock timeout):
     *       retried forever with capped exponential backoff, never dropped;</li>
     *   <li>deadlock, serialization failure and unexpected errors: {@code max-retries} retries with
     *       exponential backoff, then the dead-letter topic;</li>
     *   <li>business-permanent failures: {@code permanent-error-retries} retries (default 0), then the
     *       dead-letter topic.</li>
     * </ul>
     * If the dead-letter publication fails the record is not recovered and not committed: it is
     * delivered again.
     */
    @Bean
    DefaultErrorHandler registrationErrorHandler(DltRecoverer recoverer, NotificationProperties properties,
                                                 ConsumerMetrics metrics) {
        NotificationProperties.Retry retry = properties.retry();
        DefaultErrorHandler handler = new DefaultErrorHandler(recoverer, boundedBackOff(retry, retry.maxRetries()));
        handler.setBackOffFunction((record, exception) -> switch (FailureClassifier.classify(exception)) {
            case INFRASTRUCTURE -> unboundedBackOff(retry);
            case PERMANENT_BUSINESS -> new FixedBackOff(retry.initialInterval().toMillis(), retry.permanentErrorRetries());
            case BOUNDED_TRANSIENT -> boundedBackOff(retry, retry.maxRetries());
        });
        handler.addNotRetryableExceptions(InvalidEventException.class, UnsupportedSchemaException.class);
        // The offset of a dead-lettered record is committed (through the container's MANUAL_IMMEDIATE
        // commit) once the dead-letter publication is confirmed, so it is not dead-lettered twice
        // after a restart.
        handler.setCommitRecovered(true);
        return handler;
    }

    /** Makes the delivery attempt number available to the listener (counted into {@code otc.consumer.retries}). */
    @Bean
    ContainerCustomizer<Object, Object, ConcurrentMessageListenerContainer<Object, Object>> deliveryAttemptCustomizer() {
        return container -> container.getContainerProperties().setDeliveryAttemptHeader(true);
    }

    public static BackOff boundedBackOff(NotificationProperties.Retry retry, int maxRetries) {
        ExponentialBackOff backOff = new ExponentialBackOff(retry.initialInterval().toMillis(), retry.multiplier());
        backOff.setMaxInterval(retry.maxInterval().toMillis());
        backOff.setMaxAttempts(maxRetries);
        return backOff;
    }

    public static BackOff unboundedBackOff(NotificationProperties.Retry retry) {
        ExponentialBackOff backOff = new ExponentialBackOff(retry.initialInterval().toMillis(), retry.multiplier());
        backOff.setMaxInterval(retry.maxInterval().toMillis());
        return backOff;
    }
}
