package com.jay.outdoor.activity.readcache;

/** The read-cache Redis connection failed, timed out or its circuit is open. Never thrown to the HTTP caller. */
public class CacheRedisUnavailableException extends RuntimeException {
    public CacheRedisUnavailableException(String message, Throwable cause) {
        super(message, cause);
    }
}
