package com.jay.outdoor.activity.readcache;

/** A local follower stopped waiting for the leader. The leader's work is NOT cancelled. */
public class RebuildWaitTimeoutException extends RuntimeException {
    public RebuildWaitTimeoutException() {
        super("Timed out waiting for the cache rebuild leader");
    }
}
