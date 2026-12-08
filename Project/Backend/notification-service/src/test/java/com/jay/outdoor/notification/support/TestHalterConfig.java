package com.jay.outdoor.notification.support;

import com.jay.outdoor.notification.lab.ProcessHalter;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

import java.util.concurrent.atomic.AtomicInteger;

/** Replaces the real halt with a simulated one that records the call. */
@TestConfiguration
public class TestHalterConfig {

    public static final AtomicInteger HALTS = new AtomicInteger();

    @Bean
    @Primary
    ProcessHalter testProcessHalter() {
        return status -> {
            HALTS.incrementAndGet();
            throw new SimulatedHalt(status);
        };
    }
}
