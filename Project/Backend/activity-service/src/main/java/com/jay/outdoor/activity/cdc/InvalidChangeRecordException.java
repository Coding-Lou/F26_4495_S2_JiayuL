package com.jay.outdoor.activity.cdc;

/**
 * A record that can never be processed, however often it is retried: malformed JSON, no id, no
 * revision where one is required, an unknown operation. It is NOT retried; the consumer sends it to
 * the dead-letter topic. The message never contains the record body (no payload in logs).
 */
public class InvalidChangeRecordException extends RuntimeException {

    public InvalidChangeRecordException(String message) {
        super(message);
    }

    public InvalidChangeRecordException(String message, Throwable cause) {
        super(message, cause);
    }
}
