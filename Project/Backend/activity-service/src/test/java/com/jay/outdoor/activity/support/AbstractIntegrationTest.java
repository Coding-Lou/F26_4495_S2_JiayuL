package com.jay.outdoor.activity.support;

import com.jay.outdoor.activity.client.TrailCatalogClient;
import org.junit.jupiter.api.BeforeEach;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.testcontainers.service.connection.ServiceConnection;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.util.UUID;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

@SpringBootTest(properties = {
        "activity.registration.poller.enabled=false",
        // Tests drive the consumer by hand: pending entries are retryable at once. Tests that
        // exercise the idle threshold change the value on RegistrationConsumerProperties.
        "activity.registration.consumer.min-idle=0ms",
        // Lets the read API tests assert the number of SQL statements (no N+1).
        "spring.jpa.properties.hibernate.generate_statistics=true",
        // The pre-cache read path: these tests mutate rows directly and read them back at once.
        // The read cache has its own test base (AbstractReadCacheTest) with the cache enabled.
        "activity.read-cache.enabled=false",
        "activity.read-cache.relay.poll-enabled=false",
        "activity.read-cache.reconcile.enabled=false"
})
@AutoConfigureMockMvc
public abstract class AbstractIntegrationTest {

    @ServiceConnection
    static final PostgreSQLContainer postgres = TestPostgres.INSTANCE;

    @ServiceConnection(name = "redis")
    static final GenericContainer<?> redis = TestRedis.INSTANCE;

    @MockitoBean
    protected JwtDecoder jwtDecoder;

    @MockitoBean
    protected TrailCatalogClient trailCatalogClient;

    @BeforeEach
    void availableTrail() {
        when(trailCatalogClient.trailExists(any(UUID.class))).thenReturn(true);
    }
}
