package com.jay.outdoor.activity.readcache;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Stable serialization and safe failure of the cache envelope. */
class EnvelopeCodecTests {

    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final EnvelopeCodec codec = new EnvelopeCodec(new ReadCacheMetrics(registry));

    private double deserializeErrors() {
        return registry.find("otc.cache.redis.errors").tag("op", "deserialize").counters().stream()
                .mapToDouble(c -> c.count()).sum();
    }

    @Test
    void aPositiveEnvelopeRoundTripsExactly() {
        UUID id = UUID.randomUUID();
        CacheEnvelope envelope = CaffeineEventCacheTests.positive(id, 7);
        assertEquals(envelope, codec.read(codec.write(envelope), id).orElseThrow());
    }

    @Test
    void aNegativeEnvelopeRoundTrips() {
        UUID id = UUID.randomUUID();
        CacheEnvelope negative = CacheEnvelope.negative(id, 123);
        CacheEnvelope back = codec.read(codec.write(negative), id).orElseThrow();
        assertTrue(back.negative());
        assertEquals(0, back.revision());
    }

    @Test
    void garbageIsAMissAndCounted() {
        UUID id = UUID.randomUUID();
        assertTrue(codec.read("{not json", id).isEmpty());
        assertTrue(codec.read("", id).isEmpty());
        assertEquals(2, deserializeErrors());
    }

    @Test
    void anotherSchemaResourceOrKeyIsAMiss() {
        UUID id = UUID.randomUUID();
        CacheEnvelope good = CaffeineEventCacheTests.positive(id, 1);
        String json = codec.write(good);
        assertTrue(codec.read(json.replace("\"schema\":1", "\"schema\":2"), id).isEmpty(), "future schema");
        assertTrue(codec.read(json.replace("event_detail", "event_list"), id).isEmpty(), "other resource");
        assertTrue(codec.read(json, UUID.randomUUID()).isEmpty(), "entry built for another event");
    }

    @Test
    void aPayloadThatNamesAClassIsNeverInstantiated() {
        UUID id = UUID.randomUUID();
        String hostile = "{\"@class\":\"java.lang.ProcessBuilder\",\"command\":[\"touch\",\"/tmp/pwned\"],"
                + "\"schema\":1,\"resource\":\"event_detail\",\"key\":\"" + id + "\"}";
        assertTrue(codec.read(hostile, id).isEmpty());
    }

    @Test
    void aNegativeEnvelopeWithAPayloadIsInconsistentAndRejected() {
        UUID id = UUID.randomUUID();
        CacheEnvelope good = CaffeineEventCacheTests.positive(id, 1);
        String inconsistent = codec.write(good).replace("\"negative\":false", "\"negative\":true");
        assertTrue(codec.read(inconsistent, id).isEmpty());
    }
}
