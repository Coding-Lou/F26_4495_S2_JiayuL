package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.NotificationProperties;
import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ConsumerStrategyTest {

    private static NotificationProperties props(ConsumerMode mode, boolean lab) {
        return new NotificationProperties(
                new NotificationProperties.Kafka("t", ".DLT", "g", false, 3, 1),
                new NotificationProperties.Consumer(mode, 1, false), null, null,
                new NotificationProperties.PerfLab(lab, "k"));
    }

    @Test
    void unsafeModeCannotBeSelectedWithoutTheLabFlag() {
        assertThatThrownBy(() -> new ConsumerStrategy(props(ConsumerMode.UNSAFE_NO_INBOX, false)))
                .isInstanceOf(IllegalStateException.class);
        ConsumerStrategy strategy = new ConsumerStrategy(props(ConsumerMode.INBOX, false));
        assertThatThrownBy(() -> strategy.set(ConsumerMode.UNSAFE_NO_INBOX)).isInstanceOf(IllegalStateException.class);
        assertThat(strategy.current()).isEqualTo(ConsumerMode.INBOX);
    }

    @Test
    void unsafeModeIsAvailableInTheLab() {
        ConsumerStrategy strategy = new ConsumerStrategy(props(ConsumerMode.INBOX, true));
        strategy.set(ConsumerMode.UNSAFE_NO_INBOX);
        assertThat(strategy.current()).isEqualTo(ConsumerMode.UNSAFE_NO_INBOX);
    }
}
