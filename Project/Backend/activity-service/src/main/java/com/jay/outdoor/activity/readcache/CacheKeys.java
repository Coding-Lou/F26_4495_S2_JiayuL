package com.jay.outdoor.activity.readcache;

import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * Redis key layout of the read cache, all under {@code activity.read-cache.namespace}
 * (default {@code otc:read-cache:v1}), disjoint from the admission keys ({@code groupevent:*}).
 *
 * <pre>
 *   otc:read-cache:v1:event:{&lt;id&gt;}:data    hash {v, b}   entry (TTL)
 *   otc:read-cache:v1:event:{&lt;id&gt;}:fence   string        highest valid revision (no TTL)
 *   otc:read-cache:v1:event:{&lt;id&gt;}:lock    string        rebuild lock token (lease)
 *   otc:read-cache:v1:invalidate           pub/sub channel  "id|revision|commitMillis"
 * </pre>
 * The braces are a Redis Cluster hash tag: the three keys of one event always share a slot, so
 * the Lua scripts that touch them stay valid on a cluster.
 */
@Component
public class CacheKeys {

    private final String namespace;

    public CacheKeys(ReadCacheProperties properties) {
        this.namespace = properties.namespace();
    }

    public String data(UUID id) {
        return namespace + ":event:{" + id + "}:data";
    }

    public String fence(UUID id) {
        return namespace + ":event:{" + id + "}:fence";
    }

    public String lock(UUID id) {
        return namespace + ":event:{" + id + "}:lock";
    }

    public String channel() {
        return namespace + ":invalidate";
    }
}
