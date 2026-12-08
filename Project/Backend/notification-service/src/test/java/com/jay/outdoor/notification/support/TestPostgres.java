package com.jay.outdoor.notification.support;

import org.testcontainers.postgresql.PostgreSQLContainer;

/** One PostgreSQL container shared by every Spring integration test of this module. */
public final class TestPostgres {

    public static final PostgreSQLContainer INSTANCE =
            new PostgreSQLContainer("postgres:17-alpine")
                    .withDatabaseName("notification_db")
                    .withUsername("test_user")
                    .withPassword("test_password");

    static {
        INSTANCE.start();
    }

    private TestPostgres() {
    }
}
