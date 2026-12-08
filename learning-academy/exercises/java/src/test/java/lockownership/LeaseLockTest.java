package lockownership;

import io.lettuce.core.api.StatefulRedisConnection;
import io.lettuce.core.api.sync.RedisCommands;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.junit.jupiter.Testcontainers;
import support.Infra;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class LeaseLockTest {

    private StatefulRedisConnection<String, String> connection;
    private RedisCommands<String, String> redis;
    private String key;

    @BeforeEach
    void connect() {
        connection = Infra.redisClient().connect();
        redis = connection.sync();
        key = "ex:lock:" + UUID.randomUUID();
    }

    @AfterEach
    void close() {
        redis.del(key);
        connection.close();
    }

    @Test
    void exactlyOneOfTwentyConcurrentCallersAcquiresTheLock() throws Exception {
        int callers = 20;
        ExecutorService pool = Executors.newFixedThreadPool(callers);
        CountDownLatch go = new CountDownLatch(1);
        try {
            List<Future<Optional<String>>> results = new ArrayList<>();
            for (int i = 0; i < callers; i++) {
                results.add(pool.submit(() -> {
                    // A connection per caller, like separate service instances.
                    try (StatefulRedisConnection<String, String> own = Infra.redisClient().connect()) {
                        go.await();
                        return new LeaseLock(own.sync()).tryAcquire(key, Duration.ofSeconds(10));
                    }
                }));
            }
            go.countDown();
            int owners = 0;
            String winner = null;
            for (Future<Optional<String>> f : results) {
                Optional<String> token = f.get(20, TimeUnit.SECONDS);
                if (token.isPresent()) {
                    owners++;
                    winner = token.get();
                }
            }
            assertThat(owners).isEqualTo(1);
            assertThat(redis.get(key)).isEqualTo(winner);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void theLockAlwaysCarriesAnExpiry() {
        LeaseLock lock = new LeaseLock(redis);
        assertThat(lock.tryAcquire(key, Duration.ofSeconds(5))).isPresent();
        assertThat(redis.pttl(key)).isBetween(1L, 5_000L);
    }

    @Test
    void everyAcquisitionGetsAFreshToken() {
        LeaseLock lock = new LeaseLock(redis);
        String first = lock.tryAcquire(key, Duration.ofSeconds(5)).orElseThrow();
        assertThat(lock.release(key, first)).isTrue();
        String second = lock.tryAcquire(key, Duration.ofSeconds(5)).orElseThrow();
        assertThat(second).isNotEqualTo(first);
    }

    @Test
    void aNonOwnerCannotReleaseTheLock() {
        LeaseLock lock = new LeaseLock(redis);
        String owner = lock.tryAcquire(key, Duration.ofSeconds(5)).orElseThrow();
        assertThat(lock.release(key, "someone-else")).isFalse();
        assertThat(redis.get(key)).isEqualTo(owner);
        assertThat(lock.release(key, owner)).isTrue();
        assertThat(redis.exists(key)).isZero();
        assertThat(lock.release(key, owner)).as("releasing twice is harmless").isFalse();
    }

    @Test
    void anOwnerThatStalledPastItsLeaseCannotDeleteTheSuccessorsLock() throws InterruptedException {
        LeaseLock lock = new LeaseLock(redis);
        String stalled = lock.tryAcquire(key, Duration.ofMillis(200)).orElseThrow();
        assertThat(lock.tryAcquire(key, Duration.ofSeconds(5))).as("still held").isEmpty();

        Thread.sleep(400);                                     // e.g. a long GC pause: the lease expires
        String successor = lock.tryAcquire(key, Duration.ofSeconds(5)).orElseThrow();

        assertThat(lock.release(key, stalled)).isFalse();      // the old owner wakes up and tries to unlock
        assertThat(redis.get(key)).isEqualTo(successor);       // the successor still holds its lock
    }
}
