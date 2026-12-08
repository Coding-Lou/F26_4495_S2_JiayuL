package support;

import io.lettuce.core.RedisClient;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.kafka.KafkaContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;

/**
 * Shared throwaway containers for the exercises that need real infrastructure.
 *
 * Each container starts lazily the first time a test asks for it and is reused by every test class
 * in the same Maven run (Testcontainers' Ryuk removes it when the JVM exits). Test classes that use
 * this are annotated {@code @Testcontainers(disabledWithoutDocker = true)} and {@code @Tag("docker")},
 * so without Docker they are skipped, never reported as passing.
 */
public final class Infra {

    private static PostgreSQLContainer postgres;
    private static GenericContainer<?> redis;
    private static KafkaContainer kafka;
    private static RedisClient redisClient;

    private Infra() {
    }

    public static synchronized PostgreSQLContainer postgres() {
        if (postgres == null) {
            postgres = new PostgreSQLContainer("postgres:17-alpine");
            postgres.start();
        }
        return postgres;
    }

    /** A new JDBC connection (auto-commit on) to the shared PostgreSQL container. */
    public static Connection newConnection() throws SQLException {
        PostgreSQLContainer pg = postgres();
        return DriverManager.getConnection(pg.getJdbcUrl(), pg.getUsername(), pg.getPassword());
    }

    public static synchronized GenericContainer<?> redis() {
        if (redis == null) {
            redis = new GenericContainer<>(DockerImageName.parse("redis:7")).withExposedPorts(6379);
            redis.start();
        }
        return redis;
    }

    /** One shared Lettuce client; callers open (and close) their own connections. */
    public static synchronized RedisClient redisClient() {
        if (redisClient == null) {
            GenericContainer<?> r = redis();
            redisClient = RedisClient.create("redis://" + r.getHost() + ":" + r.getMappedPort(6379));
        }
        return redisClient;
    }

    public static synchronized KafkaContainer kafka() {
        if (kafka == null) {
            kafka = new KafkaContainer("apache/kafka:4.2.2");
            kafka.start();
        }
        return kafka;
    }
}
