package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.config.KafkaConsumerConfig;
import com.jay.outdoor.notification.config.NotificationProperties;
import com.jay.outdoor.notification.consumer.FailureClassifier.Kind;
import com.jay.outdoor.notification.event.PermanentBusinessException;
import com.jay.outdoor.notification.event.TransientProcessingException;
import org.junit.jupiter.api.Test;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.dao.DeadlockLoserDataAccessException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.kafka.listener.ListenerExecutionFailedException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionTimedOutException;
import org.springframework.util.backoff.BackOffExecution;

import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.sql.SQLTransientConnectionException;
import java.time.Duration;

import static org.assertj.core.api.Assertions.assertThat;

class FailureClassifierTest {

    @Test
    void databaseOutageIsInfrastructureEvenWhenWrapped() {
        assertThat(FailureClassifier.classify(new CannotGetJdbcConnectionException("down"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new CannotCreateTransactionException("down"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new DataAccessResourceFailureException("down"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new ListenerExecutionFailedException("wrapped",
                new CannotCreateTransactionException("down", new SQLTransientConnectionException("pool timeout")))))
                .isEqualTo(Kind.INFRASTRUCTURE);
    }

    @Test
    void permanentBusinessErrorsAreRecognisedThroughWrappers() {
        assertThat(FailureClassifier.classify(new PermanentBusinessException("rule"))).isEqualTo(Kind.PERMANENT_BUSINESS);
        assertThat(FailureClassifier.classify(new ListenerExecutionFailedException("wrapped",
                new PermanentBusinessException("rule")))).isEqualTo(Kind.PERMANENT_BUSINESS);
    }

    @Test
    void deadlocksTransientFaultsAndUnknownErrorsAreBoundedTransient() {
        assertThat(FailureClassifier.classify(new DeadlockLoserDataAccessException("deadlock", null))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        assertThat(FailureClassifier.classify(new TransientProcessingException("injected"))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        assertThat(FailureClassifier.classify(new IllegalStateException("bug"))).isEqualTo(Kind.BOUNDED_TRANSIENT);
    }

    @Test
    void aSlowButAliveDatabaseIsInfrastructureNotBoundedTransient() {
        assertThat(FailureClassifier.classify(new QueryTimeoutException("query timeout"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new TransactionTimedOutException("transaction timeout"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new SQLTimeoutException("jdbc timeout"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new CannotAcquireLockException("lock timeout"))).isEqualTo(Kind.INFRASTRUCTURE);
        // PostgreSQL SQLSTATEs, as raw driver exceptions (any wrapper around them is irrelevant).
        assertThat(FailureClassifier.classify(new SQLException("lock not available", "55P03"))).isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new SQLException("canceling statement due to statement timeout", "57014")))
                .isEqualTo(Kind.INFRASTRUCTURE);
        assertThat(FailureClassifier.classify(new ListenerExecutionFailedException("wrapped",
                new TransactionTimedOutException("tx", new SQLTimeoutException("slow"))))).isEqualTo(Kind.INFRASTRUCTURE);
    }

    @Test
    void deadlocksAndSerializationFailuresStayBounded() {
        assertThat(FailureClassifier.classify(new DeadlockLoserDataAccessException("deadlock", null))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        assertThat(FailureClassifier.classify(new CannotSerializeTransactionException("serialization"))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        assertThat(FailureClassifier.classify(new SQLException("deadlock detected", "40P01"))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        assertThat(FailureClassifier.classify(new SQLException("could not serialize access", "40001"))).isEqualTo(Kind.BOUNDED_TRANSIENT);
        // A lock exception that actually carries a deadlock SQLSTATE is a deadlock, not a lock timeout.
        assertThat(FailureClassifier.classify(new CannotAcquireLockException("wrapped deadlock",
                new SQLException("deadlock detected", "40P01")))).isEqualTo(Kind.BOUNDED_TRANSIENT);
    }

    @Test
    void aTimeoutIsRetriedWithoutAnEndAndNeverDeadLettered() {
        NotificationProperties.Retry retry = new NotificationProperties.Retry(
                Duration.ofMillis(10), 2.0, Duration.ofMillis(50), 3, 0);
        // The same decision the error handler takes: INFRASTRUCTURE gets an unbounded backoff ...
        assertThat(FailureClassifier.classify(new QueryTimeoutException("slow"))).isEqualTo(Kind.INFRASTRUCTURE);
        BackOffExecution timeoutBackOff = KafkaConsumerConfig.unboundedBackOff(retry).start();
        // ... that is still handing out (capped) intervals far beyond max-retries, so nothing gives up.
        for (int i = 0; i < 50; i++) {
            long next = timeoutBackOff.nextBackOff();
            assertThat(next).isNotEqualTo(BackOffExecution.STOP).isLessThanOrEqualTo(50L);
        }
        // A deadlock, by contrast, stops after max-retries and is dead-lettered.
        BackOffExecution deadlockBackOff = KafkaConsumerConfig.boundedBackOff(retry, retry.maxRetries()).start();
        for (int i = 0; i < 3; i++) {
            assertThat(deadlockBackOff.nextBackOff()).isNotEqualTo(BackOffExecution.STOP);
        }
        assertThat(deadlockBackOff.nextBackOff()).isEqualTo(BackOffExecution.STOP);
    }
}
