package com.jay.outdoor.activity.readcache;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

import java.util.Optional;
import java.util.UUID;

/**
 * Stable JSON for {@link CacheEnvelope}. It reads and writes one concrete record type: no default
 * typing, no polymorphic deserialization, so a Redis value can never choose the class to instantiate.
 * A value that does not parse, or that has another schema, resource kind or key, is a cache miss
 * (and is counted), never an error for the caller.
 */
@Component
public class EnvelopeCodec {

    private static final Logger log = LoggerFactory.getLogger(EnvelopeCodec.class);

    private final JsonMapper mapper = JsonMapper.builder().build();
    private final ReadCacheMetrics metrics;

    public EnvelopeCodec(ReadCacheMetrics metrics) {
        this.metrics = metrics;
    }

    public String write(CacheEnvelope envelope) {
        return mapper.writeValueAsString(envelope);
    }

    /** Empty when the text is unusable for {@code id}; the reason is counted as a deserialization error. */
    public Optional<CacheEnvelope> read(String json, UUID id) {
        if (json == null) {
            return Optional.empty();
        }
        try {
            CacheEnvelope envelope = mapper.readValue(json, CacheEnvelope.class);
            if (envelope.schema() != CacheEnvelope.SCHEMA
                    || !CacheEnvelope.EVENT_DETAIL.equals(envelope.resource())
                    || !id.toString().equals(envelope.key())
                    || (envelope.negative() ? envelope.payload() != null : envelope.payload() == null)) {
                metrics.redisError("deserialize");
                return Optional.empty();
            }
            return Optional.of(envelope);
        } catch (RuntimeException e) {
            metrics.redisError("deserialize");
            log.warn("Unreadable read-cache entry for event {} ({})", id, e.getClass().getSimpleName());
            return Optional.empty();
        }
    }
}
