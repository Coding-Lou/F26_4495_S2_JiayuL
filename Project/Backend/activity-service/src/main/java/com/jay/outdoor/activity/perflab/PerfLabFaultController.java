package com.jay.outdoor.activity.perflab;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Test-only endpoint of the Performance and Reliability Lab; exists only when
 * {@code activity.perf-lab.enabled=true}. Authenticated by the shared secret header
 * {@code X-Perf-Lab-Key} ({@code activity.perf-lab.key}, no default): an empty key refuses every
 * request with 404, a missing or wrong header gets 403. It never touches admission and is not routed
 * by any ingress.
 */
@RestController
@RequestMapping("/internal/perf-lab/consumer")
@ConditionalOnProperty(prefix = "activity.perf-lab", name = "enabled", havingValue = "true")
public class PerfLabFaultController {

    static final String KEY_HEADER = "X-Perf-Lab-Key";

    private final PerfLabFaultSwitch faults;
    private final byte[] configuredKeyDigest;

    public PerfLabFaultController(PerfLabFaultSwitch faults, @Value("${activity.perf-lab.key:}") String key) {
        this.faults = faults;
        this.configuredKeyDigest = key == null || key.isBlank() ? null : sha256(key);
    }

    public record ModeRequest(String mode) {
    }

    @GetMapping
    public ResponseEntity<?> status(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        return refusal != null ? refusal : ResponseEntity.ok(body());
    }

    @PostMapping
    public ResponseEntity<?> setMode(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                     @RequestBody(required = false) ModeRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        ConsumerFaultMode mode = parse(request == null ? null : request.mode());
        if (mode == null) {
            return ResponseEntity.badRequest().body(Map.of("error",
                    "mode must be one of NONE, PAUSED_BEFORE_READ, STOP_AFTER_READ"));
        }
        faults.set(mode);
        return ResponseEntity.ok(body());
    }

    private ResponseEntity<Void> refuse(String key) {
        if (configuredKeyDigest == null) {
            return ResponseEntity.status(HttpStatus.NOT_FOUND).build();
        }
        // Digests have a fixed length, so the comparison is constant-time for any input.
        if (key == null || !MessageDigest.isEqual(configuredKeyDigest, sha256(key))) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN).build();
        }
        return null;
    }

    private Map<String, Object> body() {
        Instant resetAt = faults.autoResetAt();
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("mode", faults.mode().name());
        body.put("autoResetAt", resetAt == null ? null : resetAt.toString());
        body.put("autoResetSeconds", faults.autoReset().toSeconds());
        return body;
    }

    private static ConsumerFaultMode parse(String value) {
        if (value == null) {
            return null;
        }
        try {
            return ConsumerFaultMode.valueOf(value.trim().toUpperCase(Locale.ROOT));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }

    private static byte[] sha256(String value) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
