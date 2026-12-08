package com.jay.outdoor.notification;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.ConfigurationPropertiesScan;
import org.springframework.scheduling.annotation.EnableScheduling;

/**
 * Downstream consumer of the registration domain events (topic {@code events.Registration}).
 *
 * <p>It keeps an inbox (idempotency), a projection of every registration (current state) and a
 * persisted notification <em>intent</em> per event. Nothing is ever sent to anybody: no e-mail, no
 * SMS, no HTTP call. The persisted rows are the observable business effect that the Performance Lab
 * counts when it measures duplicate delivery, crashes and replays.
 */
@SpringBootApplication
@ConfigurationPropertiesScan
@EnableScheduling
public class NotificationServiceApplication {

    public static void main(String[] args) {
        SpringApplication.run(NotificationServiceApplication.class, args);
    }
}
