package com.jay.outdoor.activity.readcache;

import java.time.Duration;
import java.util.UUID;

/** Mutable builder for {@link ReadCacheProperties}: the defaults of production, one field changed per test. */
public final class ReadCacheTestProps {

    public String namespace = "otc:read-cache:test:" + UUID.randomUUID().toString().substring(0, 8);
    public long l1MaxSize = 5000;
    public Duration l1Ttl = Duration.ofSeconds(15);
    public Duration l1NegativeTtl = Duration.ofSeconds(3);
    public Duration l2Ttl = Duration.ofSeconds(180);
    public double l2Jitter = 0.2;
    public Duration l2NegativeTtl = Duration.ofSeconds(10);
    public Duration commandTimeout = Duration.ofMillis(300);
    public int circuitFailures = 3;
    public Duration circuitOpen = Duration.ofSeconds(2);
    public Duration lockLease = Duration.ofSeconds(5);
    public Duration followerWait = Duration.ofSeconds(2);
    public int maxConcurrent = 8;
    public Duration acquireTimeout = Duration.ofSeconds(3);
    public Duration localFollowerWait = Duration.ofSeconds(5);
    public int maxAttempts = 2;
    public Duration seatsTtl = Duration.ofSeconds(1);
    public long listMaxSize = 200;
    public Duration listTtl = Duration.ofSeconds(5);
    public int listMaxPage = 9;

    public static ReadCacheTestProps defaults() {
        return new ReadCacheTestProps();
    }

    public ReadCacheTestProps withNamespace(String ns) {
        this.namespace = ns;
        return this;
    }

    public ReadCacheProperties build() {
        return new ReadCacheProperties(true, namespace,
                new ReadCacheProperties.L1(l1MaxSize, l1Ttl, l1NegativeTtl, Duration.ofMinutes(10), 100_000),
                new ReadCacheProperties.L2(l2Ttl, l2Jitter, l2NegativeTtl, commandTimeout,
                        Duration.ofMillis(500), circuitFailures, circuitOpen),
                new ReadCacheProperties.Lock(lockLease, followerWait, Duration.ofMillis(5), Duration.ofMillis(20)),
                new ReadCacheProperties.Origin(maxConcurrent, acquireTimeout, Duration.ofSeconds(3),
                        localFollowerWait, maxAttempts),
                new ReadCacheProperties.Seats(seatsTtl, 5000),
                new ReadCacheProperties.ListCache(listMaxSize, listTtl, listMaxPage),
                new ReadCacheProperties.Relay(false, 200, 100, Duration.ofHours(1)),
                new ReadCacheProperties.Reconcile(false, 3000, 500));
    }
}
