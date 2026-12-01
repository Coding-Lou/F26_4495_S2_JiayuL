package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.support.TestRedis;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.listener.ChannelTopic;
import org.springframework.data.redis.listener.RedisMessageListenerContainer;
import org.springframework.transaction.PlatformTransactionManager;

import javax.sql.DataSource;
import java.time.Clock;

/**
 * One complete read-cache stack as ONE application instance would have it: its own Caffeine, its
 * own metrics registry, its own lab controls and its own Redis connection, sharing only the
 * PostgreSQL database and the Redis server with other stacks. Two stacks in one test are two
 * "JVMs" for every shared-state question (L2, lock, fence, pub/sub); the Docker lab repeats the
 * same with real containers.
 */
public final class ReadCacheStack implements AutoCloseable {

    public final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    public final ReadCacheMetrics metrics = new ReadCacheMetrics(registry);
    public final ReadCacheProperties props;
    public final CacheKeys keys;
    public final EnvelopeCodec codec;
    public final CacheLabControls controls = new CacheLabControls();
    public final RedisReadCache l2;
    public final CaffeineEventCache l1;
    public final EventOriginLoader origin;
    public final EventDetailCache cache;
    public final SeatCountCache seats;
    public final EventListCache lists;
    public final CacheInvalidationRelay relay;
    public final L1Reconciler reconciler;
    private final LettuceConnectionFactory factory;
    private final RedisMessageListenerContainer container;

    private ReadCacheStack(DataSource dataSource, PlatformTransactionManager tx, ReadCacheProperties props,
                           boolean subscribe) {
        this.props = props;
        this.keys = new CacheKeys(props);
        this.codec = new EnvelopeCodec(metrics);
        this.factory = new LettuceConnectionFactory(TestRedis.INSTANCE.getHost(), TestRedis.INSTANCE.getMappedPort(6379));
        this.factory.afterPropertiesSet();
        this.l2 = new RedisReadCache(factory, keys, codec, metrics, props, controls);
        this.l1 = new CaffeineEventCache(props, registry);
        this.origin = new EventOriginLoader(dataSource, props, metrics, Clock.systemUTC());
        this.cache = new EventDetailCache(l1, l2, origin, new RequestScopedCache(metrics), controls, props, metrics);
        this.seats = new SeatCountCache(props, origin, controls, registry);
        this.lists = new EventListCache(props, l1, metrics, controls, registry);
        this.relay = new CacheInvalidationRelay(dataSource, tx, l2, l1, metrics, props);
        this.reconciler = new L1Reconciler(l1, l2, metrics, props, controls);
        if (subscribe) {
            container = new RedisMessageListenerContainer();
            container.setConnectionFactory(factory);
            container.addMessageListener(new CacheInvalidationSubscriber(l1, metrics, controls), new ChannelTopic(keys.channel()));
            container.afterPropertiesSet();
            container.start();
        } else {
            container = null;
        }
    }

    public static ReadCacheStack create(DataSource ds, PlatformTransactionManager tx, ReadCacheProperties props,
                                        boolean subscribe) {
        return new ReadCacheStack(ds, tx, props, subscribe);
    }

    public double count(String name, String... tags) {
        var c = registry.find(name).tags(tags).counters().stream().mapToDouble(x -> x.count()).sum();
        return c;
    }

    public double listLoads() {
        return count("otc.cache.origin.loads", "resource", "event_list");
    }

    public double originLoads() {
        return count("otc.cache.origin.loads", "resource", "event_detail");
    }

    @Override
    public void close() {
        if (container != null) {
            try {
                container.destroy();
            } catch (Exception ignored) {
                // test teardown
            }
        }
        l2.close();
        factory.destroy();
    }
}
