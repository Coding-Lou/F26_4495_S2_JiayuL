package com.jay.outdoor.notification.event;

/** A failure that is expected to disappear on its own. Retried with exponential backoff, bounded. */
public class TransientProcessingException extends RuntimeException {

    public TransientProcessingException(String message) {
        super(message);
    }
}
