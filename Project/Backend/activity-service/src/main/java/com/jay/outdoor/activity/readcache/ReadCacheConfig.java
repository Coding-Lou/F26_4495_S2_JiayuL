package com.jay.outdoor.activity.readcache;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;

@Configuration
@EnableConfigurationProperties(ReadCacheProperties.class)
public class ReadCacheConfig {

    /**
     * Subscribes this JVM to the invalidation channel, on the primary connection factory (a pub/sub
     * subscription is a long-lived connection of its own and must not use the bounded-timeout
     * command connection of {@link RedisReadCache}).
     */
    @Bean
    @ConditionalOnProperty(prefix = "activity.read-cache", name = "enabled", havingValue = "true", matchIfMissing = true)
    RedisMessageListenerContainer cacheInvalidationListenerContainer(
            RedisConnectionFactory factory, CacheInvalidationSubscriber subscriber, CacheKeys keys) {
        RedisMessageListenerContainer container = new RedisMessageListenerContainer();
        container.setConnectionFactory(factory);
        container.addMessageListener(subscriber, new ChannelTopic(keys.channel()));
        return container;
    }
}
