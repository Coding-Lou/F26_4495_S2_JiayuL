package com.jay.outdoor.notification.consumer;

import com.jay.outdoor.notification.event.PermanentBusinessException;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.DeadlockLoserDataAccessException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.CannotGetJdbcConnectionException;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionTimedOutException;

import java.net.ConnectException;
import java.sql.SQLException;
import java.sql.SQLNonTransientConnectionException;
import java.sql.SQLRecoverableException;
import java.sql.SQLTimeoutException;
import java.sql.SQLTransientConnectionException;

/**
 * Decides which retry policy a failure gets. The order matters: an infrastructure outage is checked
 * first because it can be wrapped by several layers (listener, transaction, JDBC).
 *
 * <p><b>Slow is not wrong.</b> A database that is alive but slow (query timeout, transaction timeout,
 * lock acquisition timeout) is {@link Kind#INFRASTRUCTURE}: the event is good, only the database is
 * overloaded, so the record is retried with capped backoff and never dead-lettered. A deadlock or a
 * serialization failure resolves within moments by itself, so it stays {@link Kind#BOUNDED_TRANSIENT}
 * and goes to the dead-letter topic after the bound, as before. The two lock failures are told apart
 * by exception type and by the PostgreSQL SQLSTATE found anywhere in the cause chain
 * (55P03 lock not available and 57014 query canceled / statement timeout versus 40P01 deadlock and
 * 40001 serialization failure).
 *
 * <p>Replay of REAL (non-synthetic) dead-letter records is intentionally a manual operator action
 * (see the runbook): the automatic and lab replay ({@code DltReplayService}) is restricted to
 * synthetic lab events by design, so a real event is never re-injected without a human decision.
 */
public final class FailureClassifier {

    public enum Kind {
        /** The database is unreachable. Retried with backoff without limit; the record is never dropped. */
        INFRASTRUCTURE,
        /** A rule that retrying cannot fix. Retried {@code permanent-error-retries} times, then dead-lettered. */
        PERMANENT_BUSINESS,
        /** Deadlock, serialization failure, an injected transient fault, or anything unexpected. Bounded retries. */
        BOUNDED_TRANSIENT
    }

    private FailureClassifier() {
    }

    public static Kind classify(Throwable failure) {
        for (Throwable t = failure; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (isInfrastructure(t)) {
                return Kind.INFRASTRUCTURE;
            }
        }
        boolean quickResolving = false;
        for (Throwable t = failure; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (isDeadlockOrSerialization(t)) {
                quickResolving = true;
            }
        }
        if (!quickResolving) {
            for (Throwable t = failure; t != null; t = t.getCause() == t ? null : t.getCause()) {
                if (isSlowButAlive(t)) {
                    return Kind.INFRASTRUCTURE;
                }
            }
        }
        for (Throwable t = failure; t != null; t = t.getCause() == t ? null : t.getCause()) {
            if (t instanceof PermanentBusinessException) {
                return Kind.PERMANENT_BUSINESS;
            }
        }
        return Kind.BOUNDED_TRANSIENT;
    }

    private static boolean isInfrastructure(Throwable t) {
        return t instanceof CannotGetJdbcConnectionException
                || t instanceof CannotCreateTransactionException
                || t instanceof DataAccessResourceFailureException
                || t instanceof SQLTransientConnectionException
                || t instanceof SQLNonTransientConnectionException
                || t instanceof SQLRecoverableException
                || t instanceof ConnectException;
    }

    /** The database answers, but too slowly or cannot grant a lock in time: retry without giving up. */
    private static boolean isSlowButAlive(Throwable t) {
        if (t instanceof QueryTimeoutException
                || t instanceof TransactionTimedOutException
                || t instanceof SQLTimeoutException
                || t instanceof CannotAcquireLockException) {
            return true;
        }
        String state = sqlState(t);
        return "55P03".equals(state) || "57014".equals(state);
    }

    /** Resolves quickly on its own; bounded retries, then the dead-letter topic. */
    private static boolean isDeadlockOrSerialization(Throwable t) {
        if (t instanceof DeadlockLoserDataAccessException || t instanceof CannotSerializeTransactionException) {
            return true;
        }
        String state = sqlState(t);
        return "40P01".equals(state) || "40001".equals(state);
    }

    private static String sqlState(Throwable t) {
        return t instanceof SQLException sql ? sql.getSQLState() : null;
    }
}
