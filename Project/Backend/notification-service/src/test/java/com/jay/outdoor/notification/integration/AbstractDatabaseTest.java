package com.jay.outdoor.notification.integration;

import com.jay.outdoor.notification.support.TestHalterConfig;
import com.jay.outdoor.notification.support.TestPostgres;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * Database-only integration tests: real PostgreSQL, the Kafka listener is not started (no broker is
 * needed), the lab is enabled so the unsafe baseline and fault hooks can be exercised.
 */
@SpringBootTest(properties = {
        "notification.consumer.auto-startup=false",
        "notification.kafka.create-topics=false",
        "notification.perf-lab.enabled=true",
        "notification.perf-lab.key=test-lab-key",
        "spring.datasource.hikari.maximum-pool-size=20"
})
@Import(TestHalterConfig.class)
abstract class AbstractDatabaseTest {

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", TestPostgres.INSTANCE::getJdbcUrl);
        registry.add("spring.datasource.username", TestPostgres.INSTANCE::getUsername);
        registry.add("spring.datasource.password", TestPostgres.INSTANCE::getPassword);
    }
}
