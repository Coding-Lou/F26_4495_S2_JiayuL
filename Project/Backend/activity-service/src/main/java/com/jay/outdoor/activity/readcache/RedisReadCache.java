package com.jay.outdoor.activity.readcache;

import io.lettuce.core.ClientOptions;
import io.lettuce.core.SocketOptions;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.ClassPathResource;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.data.redis.connection.RedisStandaloneConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceClientConfiguration;
import org.springframework.data.redis.connection.lettuce.LettuceConnectionFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

import jakarta.annotation.PreDestroy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Supplier;

/**
 * L2: the shared read cache in Redis.
 *
 * <p>It uses its OWN Lettuce connection with short, bounded timeouts and commands rejected while
 * disconnected, so a Redis problem costs a read at most {@code l2.command-timeout}, never the
 * 2 s of the admission connection. The admission path ({@code GroupEventSeatStore}) is untouched
 * and keeps its own connection and failure semantics.
 *
 * <p>A small circuit breaker skips Redis for {@code l2.circuit-open} after
 * {@code l2.circuit-failures} consecutive failures, so an outage does not make every request wait
 * for a timeout (a retry storm). Every failure surfaces as {@link CacheRedisUnavailableException}.
 */
@Component
public class RedisReadCache {

    private static final Logger log = LoggerFactory.getLogger(RedisReadCache.class);

    private static final DefaultRedisScript<String> POPULATE = script("rc-populate.lua");
    private static final DefaultRedisScript<String> INVALIDATE = script("rc-invalidate.lua");
    private static final DefaultRedisScript<Long> INIT_FENCE = longScript("rc-init-fence.lua");
    private static final DefaultRedisScript<Long> UNLOCK = longScript("rc-unlock.lua");

    private final StringRedisTemplate redis;
    private final LettuceConnectionFactory ownedFactory;
    private final CacheKeys keys;
    private final EnvelopeCodec codec;
    private final ReadCacheMetrics metrics;
    private final ReadCacheProperties properties;
    private final CacheLabControls controls;

    private final AtomicInteger consecutiveFailures = new AtomicInteger();
    private final AtomicLong circuitOpenUntilNanos = new AtomicLong();

    public RedisReadCache(
            RedisConnectionFactory primary,
            CacheKeys keys,
            EnvelopeCodec codec,
            ReadCacheMetrics metrics,
            ReadCacheProperties properties,
            CacheLabControls controls
    ) {
        this.controls = controls;
        this.keys = keys;
        this.codec = codec;
        this.metrics = metrics;
        this.properties = properties;

        RedisConnectionFactory factory = primary;
        LettuceConnectionFactory owned = null;
        if (primary instanceof LettuceConnectionFactory lettuce && lettuce.getStandaloneConfiguration() != null) {
            ReadCacheProperties.L2 l2 = properties.l2();
            LettuceClientConfiguration.LettuceClientConfigurationBuilder clientBuilder = LettuceClientConfiguration.builder();
            if (lettuce.isUseSsl()) {
                clientBuilder.useSsl();                  // keep TLS when the primary connection uses it
            }
            LettuceClientConfiguration client = clientBuilder
                    .commandTimeout(l2.commandTimeout())
                    .clientOptions(ClientOptions.builder()
                            .socketOptions(SocketOptions.builder().connectTimeout(l2.connectTimeout()).build())
                            .disconnectedBehavior(ClientOptions.DisconnectedBehavior.REJECT_COMMANDS)
                            .build())
                    .build();
            RedisStandaloneConfiguration standalone = new RedisStandaloneConfiguration(
                    lettuce.getStandaloneConfiguration().getHostName(), lettuce.getStandaloneConfiguration().getPort());
            standalone.setDatabase(lettuce.getStandaloneConfiguration().getDatabase());
            standalone.setPassword(lettuce.getStandaloneConfiguration().getPassword());
            standalone.setUsername(lettuce.getStandaloneConfiguration().getUsername());   // ACL user, if any
            owned = new LettuceConnectionFactory(standalone, client);
            owned.afterPropertiesSet();
            factory = owned;
        }
        this.ownedFactory = owned;
        this.redis = new StringRedisTemplate(factory);
        this.redis.afterPropertiesSet();
    }

    @PreDestroy
    void close() {
        if (ownedFactory != null) {
            ownedFactory.destroy();
        }
    }

    // ---- entry -------------------------------------------------------------------------------

    /** The cached envelope, or empty (absent, expired or unreadable). */
    public Optional<CacheEnvelope> get(UUID id) {
        Object raw = call("get", () -> redis.opsForHash().get(keys.data(id), "b"));
        return raw == null ? Optional.empty() : codec.read(raw.toString(), id);
    }

    /** Version-fenced write. {@code lockToken} null = no ownership check. */
    public PopulateResult populate(UUID id, CacheEnvelope envelope, String lockToken) {
        long ttlMs = jitteredTtlMillis(envelope.negative() ? properties.l2().negativeTtl() : properties.l2().ttl(),
                properties.l2().ttlJitter(), ThreadLocalRandom.current().nextDouble());
        String json = codec.write(envelope);
        String result = call("populate", () -> redis.execute(POPULATE,
                List.of(keys.data(id), keys.fence(id), keys.lock(id)),
                Long.toString(envelope.revision()), json, Long.toString(ttlMs),
                lockToken == null ? "" : lockToken, lockToken == null ? "0" : "1"));
        if (result == null) {
            throw new CacheRedisUnavailableException("Redis returned no populate result", null);
        }
        try {
            return PopulateResult.valueOf(result);
        } catch (IllegalArgumentException e) {
            throw new CacheRedisUnavailableException("Unknown populate result " + result, e);
        }
    }

    /** Applies a committed revision: fence up, older entry removed. Returns the script's code. */
    public String invalidate(UUID id, long revision) {
        return call("invalidate", () -> redis.execute(INVALIDATE,
                List.of(keys.data(id), keys.fence(id)), Long.toString(revision)));
    }

    /**
     * Raises the fence to at least {@code revision}; true when it was written. A fence of revision 0
     * ("no such event") expires after three negative-entry lifetimes, so reads of unknown ids cannot
     * grow Redis without bound; a real revision is permanent.
     */
    public boolean initFence(UUID id, long revision) {
        long zeroFenceTtlMs = Math.max(1000L, properties.l2().negativeTtl().toMillis() * 3);
        Long r = call("init_fence", () -> redis.execute(INIT_FENCE, List.of(keys.fence(id)),
                Long.toString(revision), Long.toString(zeroFenceTtlMs)));
        return r != null && r == 1L;
    }

    public Optional<Long> fence(UUID id) {
        String v = call("fence", () -> redis.opsForValue().get(keys.fence(id)));
        return v == null ? Optional.empty() : Optional.of(Long.parseLong(v));
    }

    /** One MGET for many fences (anti-entropy sweep). Missing fences are absent from the map. */
    public Map<UUID, Long> fences(List<UUID> ids) {
        if (ids.isEmpty()) {
            return Map.of();
        }
        List<String> k = new ArrayList<>(ids.size());
        ids.forEach(i -> k.add(keys.fence(i)));
        List<String> values = call("fences", () -> redis.opsForValue().multiGet(k));
        Map<UUID, Long> out = new java.util.HashMap<>();
        if (values != null) {
            for (int i = 0; i < ids.size(); i++) {
                if (values.get(i) != null) {
                    out.put(ids.get(i), Long.parseLong(values.get(i)));
                }
            }
        }
        return out;
    }

    /** Revision stored in the data entry (lab and tests). */
    public Optional<Long> dataRevision(UUID id) {
        Object v = call("data_revision", () -> redis.opsForHash().get(keys.data(id), "v"));
        return v == null ? Optional.empty() : Optional.of(Long.parseLong(v.toString()));
    }

    /** Removes only the data entry of one event (cold-cache experiments). The fence is kept. */
    public void evictData(UUID id) {
        call("evict", () -> redis.delete(keys.data(id)));
    }

    // ---- lock --------------------------------------------------------------------------------

    /** SET NX PX with a random ownership token; empty when somebody else holds the lock. */
    public Optional<String> tryLock(UUID id) {
        String token = UUID.randomUUID().toString();
        Boolean ok = call("lock", () -> redis.opsForValue().setIfAbsent(keys.lock(id), token,
                properties.lock().lease()));
        return Boolean.TRUE.equals(ok) ? Optional.of(token) : Optional.empty();
    }

    /** Compare-and-delete. Returns false when the lock was already gone or belongs to another owner. */
    public boolean unlock(UUID id, String token) {
        Long r = call("unlock", () -> redis.execute(UNLOCK, List.of(keys.lock(id)), token));
        return r != null && r == 1L;
    }

    public Optional<String> lockOwner(UUID id) {
        return Optional.ofNullable(call("lock_owner", () -> redis.opsForValue().get(keys.lock(id))));
    }

    // ---- pub/sub -----------------------------------------------------------------------------

    public void publish(UUID id, long revision, long commitMillis) {
        call("publish", () -> redis.convertAndSend(keys.channel(), id + "|" + revision + "|" + commitMillis));
    }

    // ---- plumbing ----------------------------------------------------------------------------

    /** Exposed for tests: a TTL with jitter {@code r} in [0,1) mapped to plus or minus {@code jitter}. */
    static long jitteredTtlMillis(Duration base, double jitter, double r) {
        double factor = 1.0 + jitter * (2.0 * r - 1.0);
        return Math.max(1L, Math.round(base.toMillis() * factor));
    }

    boolean circuitOpen() {
        return System.nanoTime() < circuitOpenUntilNanos.get();
    }

    /** Test and lab support: forget failures and close the circuit. */
    public void resetCircuit() {
        consecutiveFailures.set(0);
        circuitOpenUntilNanos.set(0);
    }

    private <T> T call(String op, Supplier<T> action) {
        if (controls.redisFaultActive()) {
            metrics.redisError("simulated_fault");
            throw new CacheRedisUnavailableException("read-cache Redis access disabled by the lab", null);
        }
        if (circuitOpen()) {
            metrics.redisError("circuit_open");
            throw new CacheRedisUnavailableException("read-cache Redis circuit is open", null);
        }
        long start = System.nanoTime();
        try {
            T result = action.get();
            consecutiveFailures.set(0);
            metrics.redisLatency(op, Duration.ofNanos(System.nanoTime() - start));
            return result;
        } catch (RuntimeException e) {
            metrics.redisError(op);
            if (consecutiveFailures.incrementAndGet() >= properties.l2().circuitFailures()) {
                circuitOpenUntilNanos.set(System.nanoTime() + properties.l2().circuitOpen().toNanos());
                consecutiveFailures.set(0);
                log.warn("Read-cache Redis circuit opened for {} after repeated failures ({})",
                        properties.l2().circuitOpen(), e.getClass().getSimpleName());
            }
            throw new CacheRedisUnavailableException("read-cache Redis call failed: " + op, e);
        }
    }

    private static DefaultRedisScript<String> script(String name) {
        DefaultRedisScript<String> s = new DefaultRedisScript<>();
        s.setLocation(new ClassPathResource("redis/readcache/" + name));
        s.setResultType(String.class);
        return s;
    }

    private static DefaultRedisScript<Long> longScript(String name) {
        DefaultRedisScript<Long> s = new DefaultRedisScript<>();
        s.setLocation(new ClassPathResource("redis/readcache/" + name));
        s.setResultType(Long.class);
        return s;
    }
}
