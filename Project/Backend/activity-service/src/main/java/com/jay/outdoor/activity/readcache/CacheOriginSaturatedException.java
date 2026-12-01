package com.jay.outdoor.activity.readcache;

/**
 * The PostgreSQL origin bulkhead is full: too many cache rebuilds are already running in this JVM
 * and none finished within the acquire timeout. The caller gets 503 with Retry-After; the database
 * is not asked to do more than it was configured to.
 */
public class CacheOriginSaturatedException extends RuntimeException {
    public CacheOriginSaturatedException() {
        super("The event cannot be read right now");
    }
}
