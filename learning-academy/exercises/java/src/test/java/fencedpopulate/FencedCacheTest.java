package fencedpopulate;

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
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class FencedCacheTest {

    private static final Duration TTL = Duration.ofMinutes(5);

    private StatefulRedisConnection<String, String> connection;
    private RedisCommands<String, String> redis;
    private FencedCache cache;
    private String id;

    @BeforeEach
    void connect() {
        connection = Infra.redisClient().connect();
        redis = connection.sync();
        cache = new FencedCache(redis);
        id = UUID.randomUUID().toString();
    }

    @AfterEach
    void close() {
        redis.del(FencedCache.dataKey(id), FencedCache.fenceKey(id));
        connection.close();
    }

    @Test
    void withoutAFenceNothingIsWritten() {
        assertThat(cache.populate(id, 1, "v1", TTL)).isEqualTo(PopulateResult.FENCE_MISSING);
        assertThat(cache.get(id)).isEmpty();
    }

    @Test
    void theDataExpiresButTheFenceDoesNot() {
        assertThat(cache.initFence(id, 1)).isTrue();
        assertThat(cache.populate(id, 1, "v1", TTL)).isEqualTo(PopulateResult.STORED);
        assertThat(cache.get(id)).contains(new Cached(1, "v1"));
        assertThat(redis.pttl(FencedCache.dataKey(id))).isPositive();
        assertThat(redis.pttl(FencedCache.fenceKey(id))).as("no TTL on the fence").isEqualTo(-1L);
    }

    @Test
    void initFenceNeverLowersAnExistingFence() {
        cache.initFence(id, 5);
        assertThat(cache.initFence(id, 1)).isFalse();
        assertThat(cache.fence(id)).contains(5L);
    }

    @Test
    void anOlderRevisionIsRejectedAndWritesNothing() {
        cache.initFence(id, 3);
        assertThat(cache.populate(id, 2, "old", TTL)).isEqualTo(PopulateResult.REJECTED_STALE);
        assertThat(cache.get(id)).isEmpty();
        assertThat(cache.fence(id)).contains(3L);
    }

    @Test
    void aNewerPopulationRaisesTheFenceAndAnOlderOneIsThenRejected() {
        cache.initFence(id, 1);
        assertThat(cache.populate(id, 4, "v4", TTL)).isEqualTo(PopulateResult.STORED);
        assertThat(cache.fence(id)).contains(4L);
        assertThat(cache.populate(id, 3, "v3", TTL)).isEqualTo(PopulateResult.REJECTED_STALE);
        assertThat(cache.get(id)).contains(new Cached(4, "v4"));
    }

    @Test
    void theStaleRebuildRaceIsClosed() {
        cache.initFence(id, 1);
        String loadedBySlowReader = "title-at-revision-1";   // 1. reader loads revision 1 from the database
        cache.invalidate(id, 2);                             // 2. writer commits revision 2 and invalidates
        assertThat(cache.populate(id, 1, loadedBySlowReader, TTL))   // 3. slow reader tries to populate
                .isEqualTo(PopulateResult.REJECTED_STALE);
        assertThat(cache.get(id)).isEmpty();
        assertThat(cache.populate(id, 2, "title-at-revision-2", TTL)).isEqualTo(PopulateResult.STORED);
    }

    @Test
    void invalidationsAreMonotonicUnderDuplicatesAndReordering() {
        cache.initFence(id, 1);
        cache.invalidate(id, 5);
        cache.invalidate(id, 3);   // late, out of order
        cache.invalidate(id, 5);   // duplicate
        assertThat(cache.fence(id)).contains(5L);
        assertThat(cache.populate(id, 4, "v4", TTL)).isEqualTo(PopulateResult.REJECTED_STALE);
    }

    @Test
    void anOlderInvalidationNeverDeletesANewerEntry() {
        cache.initFence(id, 1);
        cache.populate(id, 7, "v7", TTL);
        cache.invalidate(id, 6);
        assertThat(cache.get(id)).contains(new Cached(7, "v7"));
        cache.invalidate(id, 8);
        assertThat(cache.get(id)).isEmpty();
    }

    @Test
    void anInvalidationWithoutAFenceCreatesOne() {
        cache.invalidate(id, 9);
        assertThat(cache.fence(id)).contains(9L);
        assertThat(cache.populate(id, 8, "v8", TTL)).isEqualTo(PopulateResult.REJECTED_STALE);
    }

    @Test
    void theFenceStillProtectsAfterTheDataExpired() throws InterruptedException {
        cache.initFence(id, 1);
        cache.populate(id, 6, "v6", Duration.ofMillis(150));
        Thread.sleep(400);
        assertThat(cache.get(id)).isEmpty();
        assertThat(cache.populate(id, 5, "v5", TTL)).isEqualTo(PopulateResult.REJECTED_STALE);
    }
}
