package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.NotificationProperties;
import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import org.springframework.stereotype.Component;

import java.util.concurrent.atomic.AtomicReference;

/**
 * The idempotency strategy in force. {@link ConsumerMode#INBOX} is the only production mode.
 * {@link ConsumerMode#UNSAFE_NO_INBOX} is the isolated baseline of the duplicate-delivery
 * experiments; it is impossible to select unless the lab flag is on, at startup and at runtime.
 */
@Component
public class ConsumerStrategy {

    private final boolean labEnabled;
    private final AtomicReference<ConsumerMode> mode = new AtomicReference<>(ConsumerMode.INBOX);

    public ConsumerStrategy(NotificationProperties properties) {
        this.labEnabled = properties.perfLab().enabled();
        set(properties.consumer().mode());
    }

    public ConsumerMode current() {
        return mode.get();
    }

    public void set(ConsumerMode requested) {
        if (requested == ConsumerMode.UNSAFE_NO_INBOX && !labEnabled) {
            throw new IllegalStateException(
                    "UNSAFE_NO_INBOX requires notification.perf-lab.enabled=true");
        }
        mode.set(requested);
    }
}
