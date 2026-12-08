package com.jay.outdoor.activity.cdc;

import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import com.jay.outdoor.activity.readcache.ReadCacheMetrics;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import com.jay.outdoor.activity.readcache.RedisReadCache;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;

/** Property binding and bean gating of the invalidation mode (no broker, no database). */
class InvalidationModeConfigurationTests {

    @Configuration
    @EnableConfigurationProperties({ReadCacheProperties.class, KafkaProperties.class})
    static class Collaborators {
        @Bean
        MeterRegistry meterRegistry() {
            return new SimpleMeterRegistry();
        }

        @Bean
        CaffeineEventCache l1() {
            return mock(CaffeineEventCache.class);
        }

        @Bean
        RedisReadCache l2() {
            return mock(RedisReadCache.class);
        }

        @Bean
        ReadCacheMetrics cacheMetrics() {
            return mock(ReadCacheMetrics.class);
        }
    }

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            // Nothing can connect: the listener container of an enabled consumer starts on its own thread and just fails to reach a broker.
            .withPropertyValues("spring.kafka.bootstrap-servers=127.0.0.1:1")
            .withUserConfiguration(Collaborators.class, CdcConsumerConfiguration.class);

    private static final String[] CDC_BEANS = {"cdcCacheInvalidationConsumer", "cdcMetrics", "cdcInvalidationHealthIndicator",
            "cdcKafkaListenerContainerFactory", "cdcDeadLetterKafkaTemplate", "debeziumChangeParser"};

    @Test
    void theDefaultModeIsTheOutboxRelayAndCreatesNoCdcBean() {
        runner.run(context -> {
            assertThat(context.getBean(ReadCacheProperties.class).invalidation().mode())
                    .isEqualTo(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY);
            for (String bean : CDC_BEANS) {
                assertThat(context).doesNotHaveBean(bean);
            }
        });
    }

    @Test
    void anExplicitOutboxRelayModeCreatesNoCdcBean() {
        runner.withPropertyValues("activity.read-cache.invalidation.mode=OUTBOX_RELAY").run(context -> {
            for (String bean : CDC_BEANS) {
                assertThat(context).doesNotHaveBean(bean);
            }
        });
    }

    @Test
    void cdcAndBothCreateTheConsumer() {
        for (String mode : new String[]{"CDC", "cdc", "BOTH", "both"}) {
            runner.withPropertyValues("activity.read-cache.invalidation.mode=" + mode).run(context -> {
                assertThat(context).hasNotFailed();
                for (String bean : CDC_BEANS) {
                    assertThat(context).hasBean(bean);
                }
            });
        }
    }

    @Test
    void theConsumerNeverExistsWhenTheReadCacheIsDisabled() {
        runner.withPropertyValues("activity.read-cache.invalidation.mode=CDC", "activity.read-cache.enabled=false").run(context -> {
            for (String bean : CDC_BEANS) {
                assertThat(context).doesNotHaveBean(bean);
            }
        });
    }

    @Test
    void theModeAndTheCdcSettingsBindFromProperties() {
        runner.withPropertyValues(
                        "activity.read-cache.invalidation.mode=both",
                        "activity.read-cache.invalidation.cdc.topic=custom.topic",
                        "activity.read-cache.invalidation.cdc.group-id=custom-group",
                        "activity.read-cache.invalidation.cdc.dlt-topic=custom.dlt",
                        "activity.read-cache.invalidation.cdc.retry.max-attempts=7",
                        "activity.read-cache.invalidation.cdc.redis-outage.max-interval=20s")
                .run(context -> {
                    ReadCacheProperties.Invalidation invalidation = context.getBean(ReadCacheProperties.class).invalidation();
                    assertThat(invalidation.mode()).isEqualTo(ReadCacheProperties.Invalidation.Mode.BOTH);
                    assertThat(invalidation.mode().relayEnabled()).isTrue();
                    assertThat(invalidation.mode().cdcEnabled()).isTrue();
                    assertThat(invalidation.cdc().topic()).isEqualTo("custom.topic");
                    assertThat(invalidation.cdc().groupId()).isEqualTo("custom-group");
                    assertThat(invalidation.cdc().dltTopic()).isEqualTo("custom.dlt");
                    assertThat(invalidation.cdc().retry().maxAttempts()).isEqualTo(7);
                    assertThat(invalidation.cdc().redisOutage().maxInterval()).isEqualTo(Duration.ofSeconds(20));
                });
    }

    @Test
    void theDocumentedDefaultsBind() {
        new ApplicationContextRunner().withUserConfiguration(Collaborators.class).run(context -> {
            ReadCacheProperties.Invalidation i = context.getBean(ReadCacheProperties.class).invalidation();
            assertThat(i.mode()).isEqualTo(ReadCacheProperties.Invalidation.Mode.OUTBOX_RELAY);
            assertThat(i.mode().relayEnabled()).isTrue();
            assertThat(i.mode().cdcEnabled()).isFalse();
            assertThat(i.cdc().topic()).isEqualTo("otc.public.group_events");
            assertThat(i.cdc().groupId()).isEqualTo("cache-invalidation");
            assertThat(i.cdc().dltTopic()).isEqualTo("otc.public.group_events.DLT");
            assertThat(i.cdc().autoOffsetReset()).isEqualTo("earliest");
            assertThat(i).isEqualTo(ReadCacheProperties.Invalidation.defaults());
        });
    }

    @Test
    void anUnknownModeFailsTheStartup() {
        runner.withPropertyValues("activity.read-cache.invalidation.mode=SOMETIMES").run(context ->
                assertThat(context).hasFailed());
    }
}
