package com.jay.outdoor.activity.perflab;

import com.jay.outdoor.activity.readcache.CacheEnvelope;
import com.jay.outdoor.activity.readcache.CacheLabControls;
import com.jay.outdoor.activity.readcache.CaffeineEventCache;
import com.jay.outdoor.activity.readcache.CacheRedisUnavailableException;
import com.jay.outdoor.activity.readcache.RedisReadCache;
import com.jay.outdoor.activity.readcache.SeatCountCache;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.Meter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.UUID;

/**
 * Test-only controls of the Cache Performance and Consistency experiments. Exists only when
 * {@code activity.perf-lab.enabled=true}; same shared-secret header and the same refusals as
 * {@link PerfLabFaultController}; never routed by the edge. It offers a fixed list of operations
 * and nothing else: no SQL, no Redis command, no shell.
 *
 * <ul>
 *   <li>{@code GET  /state/{id}}        what each layer of THIS instance holds for one event</li>
 *   <li>{@code POST /evict/{id}}        removes only that event's read-cache entries (L1, L2 data, seat count)</li>
 *   <li>{@code GET|POST /strategy}      FULL, LOCAL_SINGLE_FLIGHT, UNCOALESCED, UNCACHED (baselines)</li>
 *   <li>{@code POST|DELETE /redis-fault} the READ-CACHE Redis client fails for N seconds (max 120)</li>
 *   <li>{@code POST /gate/{id}/arm|release} pause the next rebuild of the event before it populates</li>
 *   <li>{@code POST|DELETE /invalidation-drop} this instance ignores pub/sub invalidations for N seconds (simulated loss)</li>
 *   <li>{@code POST /reconcile}         switch the anti-entropy sweep of this instance on or off</li>
 *   <li>{@code GET  /counters}          this instance's otc.cache.* meters as JSON, plus the L1 size</li>
 * </ul>
 */
@RestController
@RequestMapping("/internal/perf-lab/cache")
@ConditionalOnProperty(prefix = "activity.perf-lab", name = "enabled", havingValue = "true")
public class CacheLabController {

    private static final String KEY_HEADER = "X-Perf-Lab-Key";

    private final CacheLabControls controls;
    private final CaffeineEventCache l1;
    private final RedisReadCache l2;
    private final SeatCountCache seats;
    private final MeterRegistry registry;
    private final byte[] keyDigest;

    public CacheLabController(CacheLabControls controls, CaffeineEventCache l1, RedisReadCache l2,
                              SeatCountCache seats, MeterRegistry registry,
                              @Value("${activity.perf-lab.key:}") String key) {
        this.controls = controls;
        this.l1 = l1;
        this.l2 = l2;
        this.seats = seats;
        this.registry = registry;
        this.keyDigest = key == null || key.isBlank() ? null : sha256(key);
    }

    public record StrategyRequest(String strategy) {
    }

    public record FaultRequest(Integer seconds) {
    }

    public record ToggleRequest(Boolean enabled) {
    }

    @GetMapping("/state/{id}")
    public ResponseEntity<?> state(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                   @PathVariable UUID id) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("instance", instance());
        body.put("strategy", controls.strategy().name());
        body.put("redisFaultActive", controls.redisFaultActive());
        body.put("dropInvalidations", controls.droppingInvalidations());
        body.put("reconcileEnabled", controls.reconcileEnabled());

        Map<String, Object> l1State = new LinkedHashMap<>();
        Optional<CacheEnvelope> entry = l1.get(id);
        l1State.put("present", entry.isPresent());
        l1State.put("revision", entry.map(CacheEnvelope::revision).orElse(null));
        l1State.put("negative", entry.map(CacheEnvelope::negative).orElse(null));
        l1State.put("watermark", l1.watermark(id));
        body.put("l1", l1State);

        Map<String, Object> l2State = new LinkedHashMap<>();
        try {
            l2State.put("dataRevision", l2.dataRevision(id).orElse(null));
            l2State.put("fence", l2.fence(id).orElse(null));
            l2State.put("lockHeld", l2.lockOwner(id).isPresent());
        } catch (CacheRedisUnavailableException e) {
            l2State.put("error", "unavailable");
        }
        body.put("l2", l2State);

        CacheLabControls.Gate gate = controls.gate(id);
        Map<String, Object> gateState = new LinkedHashMap<>();
        gateState.put("armed", gate != null);
        gateState.put("reached", gate != null && gate.reached());
        gateState.put("loadedRevision", gate == null || !gate.reached() ? null : gate.loadedRevision());
        gateState.put("reachedAt", gate == null || gate.reachedAt() == null ? null : gate.reachedAt().toString());
        body.put("gate", gateState);
        return ResponseEntity.ok(body);
    }

    @PostMapping("/evict/{id}")
    public ResponseEntity<?> evict(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                   @PathVariable UUID id) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        l1.evict(id);
        seats.evict(id);
        boolean l2Evicted = true;
        try {
            l2.evictData(id);
        } catch (CacheRedisUnavailableException e) {
            l2Evicted = false;
        }
        return ResponseEntity.ok(Map.of("instance", instance(), "l1", true, "l2", l2Evicted));
    }

    @GetMapping("/strategy")
    public ResponseEntity<?> strategy(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        return refusal != null ? refusal : ResponseEntity.ok(Map.of("strategy", controls.strategy().name()));
    }

    @PostMapping("/strategy")
    public ResponseEntity<?> setStrategy(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                         @RequestBody(required = false) StrategyRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        try {
            controls.strategy(CacheLabControls.Strategy.valueOf(
                    request == null || request.strategy() == null ? "" : request.strategy().trim().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error",
                    "strategy must be one of FULL, LOCAL_SINGLE_FLIGHT, UNCOALESCED, UNCACHED"));
        }
        return ResponseEntity.ok(Map.of("strategy", controls.strategy().name()));
    }

    @PostMapping("/redis-fault")
    public ResponseEntity<?> failRedis(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                       @RequestBody(required = false) FaultRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        int seconds = request == null || request.seconds() == null ? 30 : Math.max(1, Math.min(120, request.seconds()));
        controls.failRedisReads(Duration.ofSeconds(seconds));
        return ResponseEntity.ok(Map.of("redisFaultActive", true, "seconds", seconds));
    }

    @DeleteMapping("/redis-fault")
    public ResponseEntity<?> restoreRedis(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        controls.clearRedisFault();
        l2.resetCircuit();
        return ResponseEntity.ok(Map.of("redisFaultActive", false));
    }

    /** Simulated missed notifications: this instance ignores pub/sub invalidations for N seconds (max 120). */
    @PostMapping("/invalidation-drop")
    public ResponseEntity<?> dropInvalidations(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                               @RequestBody(required = false) FaultRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        int seconds = request == null || request.seconds() == null ? 30 : Math.max(1, Math.min(120, request.seconds()));
        controls.dropInvalidations(Duration.ofSeconds(seconds));
        return ResponseEntity.ok(Map.of("dropInvalidations", true, "seconds", seconds));
    }

    @DeleteMapping("/invalidation-drop")
    public ResponseEntity<?> stopDropping(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        controls.stopDroppingInvalidations();
        return ResponseEntity.ok(Map.of("dropInvalidations", false));
    }

    /** Switches this instance's anti-entropy sweep on or off (the lab restores it to on). */
    @PostMapping("/reconcile")
    public ResponseEntity<?> reconcile(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                       @RequestBody(required = false) ToggleRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        controls.reconcileEnabled(request == null || request.enabled() == null || request.enabled());
        return ResponseEntity.ok(Map.of("reconcileEnabled", controls.reconcileEnabled()));
    }

    @PostMapping("/gate/{id}/arm")
    public ResponseEntity<?> arm(@RequestHeader(value = KEY_HEADER, required = false) String key, @PathVariable UUID id) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        controls.arm(id);
        return ResponseEntity.ok(Map.of("armed", true));
    }

    @PostMapping("/gate/{id}/release")
    public ResponseEntity<?> release(@RequestHeader(value = KEY_HEADER, required = false) String key, @PathVariable UUID id) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        controls.release(id);
        return ResponseEntity.ok(Map.of("released", true));
    }

    /** All otc.cache.* meters of this instance: counters and gauges by value, timers by count and total ms. */
    @GetMapping("/counters")
    public ResponseEntity<?> counters(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        Map<String, Object> out = new TreeMap<>();
        for (Meter meter : registry.getMeters()) {
            String name = meter.getId().getName();
            if (!name.startsWith("otc.cache.")) {
                continue;
            }
            StringBuilder label = new StringBuilder(name);
            if (!meter.getId().getTags().isEmpty()) {
                label.append('{');
                meter.getId().getTags().forEach(t -> label.append(t.getKey()).append('=').append(t.getValue()).append(','));
                label.setLength(label.length() - 1);
                label.append('}');
            }
            if (meter instanceof Counter c) {
                out.put(label.toString(), c.count());
            } else if (meter instanceof Gauge g) {
                out.put(label.toString(), g.value());
            } else if (meter instanceof Timer t) {
                out.put(label + ".count", t.count());
                out.put(label + ".totalMs", t.totalTime(java.util.concurrent.TimeUnit.MILLISECONDS));
            }
        }
        return ResponseEntity.ok(Map.of("instance", instance(), "l1Size", l1.estimatedSize(), "meters", out));
    }

    private static String instance() {
        String host = System.getenv("HOSTNAME");
        return host == null || host.isBlank() ? "local" : host;
    }

    private ResponseEntity<Void> refuse(String key) {
        if (keyDigest == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        if (key == null || !MessageDigest.isEqual(keyDigest, sha256(key))) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        return null;
    }

    private static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
