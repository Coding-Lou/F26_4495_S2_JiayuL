package streamconsumer;

import io.lettuce.core.Consumer;
import io.lettuce.core.Limit;
import io.lettuce.core.Range;
import io.lettuce.core.StreamMessage;
import io.lettuce.core.XReadArgs;
import io.lettuce.core.api.StatefulRedisConnection;
import io.lettuce.core.api.sync.RedisCommands;
import io.lettuce.core.models.stream.PendingMessage;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.testcontainers.junit.jupiter.Testcontainers;
import support.Infra;

import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.assertj.core.api.Assertions.assertThat;

@Tag("docker")
@Testcontainers(disabledWithoutDocker = true)
@Timeout(60)
class StreamWorkerTest {

    private static final String GROUP = "fulfillment";

    private StatefulRedisConnection<String, String> connection;
    private RedisCommands<String, String> redis;
    private String stream;

    @BeforeEach
    void connect() {
        connection = Infra.redisClient().connect();
        redis = connection.sync();
        stream = "ex:stream:" + UUID.randomUUID();
    }

    @AfterEach
    void close() {
        redis.del(stream);
        connection.close();
    }

    private String add(String user) {
        return redis.xadd(stream, Map.of("user", user));
    }

    private List<PendingMessage> pending() {
        return redis.xpending(stream, GROUP, Range.create("-", "+"), Limit.from(100));
    }

    @Test
    void creatingTheGroupTwiceIsHarmless() {
        StreamWorker w = new StreamWorker(redis, stream, GROUP, "w1", (id, f) -> { });
        w.ensureGroup();
        w.ensureGroup();
        assertThat(redis.xinfoGroups(stream)).hasSize(1);
    }

    @Test
    void everyNewEntryIsProcessedOnceAndAcknowledged() {
        List<String> seen = new CopyOnWriteArrayList<>();
        StreamWorker w = new StreamWorker(redis, stream, GROUP, "w1", (id, f) -> seen.add(f.get("user")));
        w.ensureGroup();
        for (int i = 0; i < 5; i++) add("u" + i);

        assertThat(w.pollOnce(10)).isEqualTo(5);
        assertThat(seen).containsExactly("u0", "u1", "u2", "u3", "u4");
        assertThat(pending()).isEmpty();
        assertThat(w.pollOnce(10)).as("nothing new").isZero();
    }

    @Test
    void aFailedEntryIsNotAcknowledgedAndIsNotRedeliveredAsNew() {
        StreamWorker w = new StreamWorker(redis, stream, GROUP, "w1", (id, f) -> {
            if (f.get("user").equals("bad")) throw new IllegalStateException("simulated failure");
        });
        w.ensureGroup();
        add("ok-1");
        String bad = add("bad");
        add("ok-2");

        assertThat(w.pollOnce(10)).isEqualTo(2);
        assertThat(pending()).extracting(PendingMessage::getId).containsExactly(bad);
        // ">" only returns entries never delivered to the group: the failed one needs recovery, not polling.
        assertThat(w.pollOnce(10)).isZero();
        assertThat(pending()).hasSize(1);
    }

    @Test
    void anEntryLeftByACrashedConsumerIsReclaimedOnlyAfterMinIdle() throws InterruptedException {
        StreamWorker setup = new StreamWorker(redis, stream, GROUP, "setup", (id, f) -> { });
        setup.ensureGroup();
        String id = add("victim");

        // A dead consumer read the entry and crashed before XACK.
        List<StreamMessage<String, String>> taken = redis.xreadgroup(
                Consumer.from(GROUP, "dead"), XReadArgs.Builder.count(10), XReadArgs.StreamOffset.lastConsumed(stream));
        assertThat(taken).hasSize(1);

        List<String> seen = new CopyOnWriteArrayList<>();
        StreamWorker rescuer = new StreamWorker(redis, stream, GROUP, "rescuer", (eid, f) -> seen.add(eid));

        assertThat(rescuer.recoverPending(Duration.ofSeconds(5), 10))
                .as("not idle long enough: the owner may still be working on it").isZero();
        assertThat(pending()).extracting(PendingMessage::getConsumer).containsExactly("dead");

        Thread.sleep(300);
        assertThat(rescuer.recoverPending(Duration.ofMillis(200), 10)).isEqualTo(1);
        assertThat(seen).containsExactly(id);
        assertThat(pending()).isEmpty();
    }

    @Test
    void aReclaimedEntryThatFailsAgainStaysPendingForTheNextRecovery() throws InterruptedException {
        StreamWorker setup = new StreamWorker(redis, stream, GROUP, "setup", (id, f) -> { });
        setup.ensureGroup();
        add("flaky");
        redis.xreadgroup(Consumer.from(GROUP, "dead"), XReadArgs.Builder.count(10), XReadArgs.StreamOffset.lastConsumed(stream));
        Thread.sleep(150);

        StreamWorker failing = new StreamWorker(redis, stream, GROUP, "r1", (id, f) -> {
            throw new IllegalStateException("still failing");
        });
        assertThat(failing.recoverPending(Duration.ofMillis(100), 10)).isZero();
        List<PendingMessage> afterFirst = pending();
        assertThat(afterFirst).hasSize(1);
        assertThat(afterFirst.get(0).getConsumer()).as("ownership moved to the claimer").isEqualTo("r1");
        assertThat(afterFirst.get(0).getRedeliveryCount()).isGreaterThanOrEqualTo(2);

        Thread.sleep(150);
        StreamWorker healthy = new StreamWorker(redis, stream, GROUP, "r2", (id, f) -> { });
        assertThat(healthy.recoverPending(Duration.ofMillis(100), 10)).isEqualTo(1);
        assertThat(pending()).isEmpty();
    }
}
