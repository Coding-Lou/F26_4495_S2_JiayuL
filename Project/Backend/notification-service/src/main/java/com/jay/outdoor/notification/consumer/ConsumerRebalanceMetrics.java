package com.jay.outdoor.notification.consumer;

import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.common.TopicPartition;
import org.springframework.kafka.listener.ConsumerAwareRebalanceListener;
import org.springframework.stereotype.Component;

import java.util.Collection;

/** Counts rebalance callbacks into {@code otc.consumer.rebalances}. */
@Component
public class ConsumerRebalanceMetrics implements ConsumerAwareRebalanceListener {

    private final ConsumerMetrics metrics;

    public ConsumerRebalanceMetrics(ConsumerMetrics metrics) {
        this.metrics = metrics;
    }

    @Override
    public void onPartitionsAssigned(Consumer<?, ?> consumer, Collection<TopicPartition> partitions) {
        metrics.rebalance(true);
    }

    @Override
    public void onPartitionsRevokedAfterCommit(Consumer<?, ?> consumer, Collection<TopicPartition> partitions) {
        metrics.rebalance(false);
    }
}
