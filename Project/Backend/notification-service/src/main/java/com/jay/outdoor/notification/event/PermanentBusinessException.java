package com.jay.outdoor.notification.event;

/**
 * A business rule failure that retrying will not fix. It is retried only {@code
 * notification.retry.permanent-error-retries} times (default 0) and then dead-lettered.
 */
public class PermanentBusinessException extends RuntimeException {

    public PermanentBusinessException(String message) {
        super(message);
    }
}
