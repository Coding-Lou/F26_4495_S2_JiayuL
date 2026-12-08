package com.jay.outdoor.notification.lab;

import com.jay.outdoor.notification.config.NotificationProperties;
import com.jay.outdoor.notification.config.NotificationProperties.ConsumerMode;
import com.jay.outdoor.notification.consumer.ConsumerMetrics;
import com.jay.outdoor.notification.consumer.ConsumerStrategy;
import com.jay.outdoor.notification.consumer.RegistrationEventListener;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.kafka.config.KafkaListenerEndpointRegistry;
import org.springframework.kafka.listener.MessageListenerContainer;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;

/**
 * Test-only controls of the event-driven experiments. Exists only when
 * {@code notification.perf-lab.enabled=true}; protected by the shared secret
 * {@code notification.perf-lab.key} sent as {@code X-Perf-Lab-Key} (the same refusals as the cache lab:
 * 404 when no key is configured, 403 for a wrong or missing key, constant-time comparison); never routed
 * by the edge. A fixed list of operations and nothing else: no SQL, no shell, no arbitrary topic.
 *
 * <ul>
 *   <li>{@code GET  /state}            independent counters and the listener state</li>
 *   <li>{@code POST /faults}           {@code {mode, count}} arm a counted fault (count 1..1000)</li>
 *   <li>{@code POST /pause|/resume}    pause or resume the listener container</li>
 *   <li>{@code POST /strategy}         {@code {strategy: INBOX | UNSAFE_NO_INBOX}}</li>
 *   <li>{@code POST /publish}          {@code ?count=N&duplicates=D&schemaVersion=1} synthetic confirmations</li>
 *   <li>{@code POST /publish-sequence} {@code {registrationId?, versions:[10,12,11,12,13]}} one registration, given order</li>
 *   <li>{@code POST /publish-poison}   one invalid record (dead-letter path)</li>
 *   <li>{@code POST /replay}           {@code ?partition=P&offset=O} replay one synthetic DLT record</li>
 *   <li>{@code GET  /participation}    {@code ?groupEventId=} confirmed count of one group event</li>
 *   <li>{@code POST /reset}            empty the business tables</li>
 * </ul>
 */
@RestController
@RequestMapping("/internal/perf-lab/events")
@ConditionalOnProperty(prefix = "notification.perf-lab", name = "enabled", havingValue = "true")
public class EventLabController {

    private static final String KEY_HEADER = "X-Perf-Lab-Key";

    private final FaultInjector faults;
    private final ConsumerStrategy strategy;
    private final ConsumerMetrics metrics;
    private final KafkaListenerEndpointRegistry registry;
    private final LabStateQueries queries;
    private final SyntheticEventPublisher publisher;
    private final DltReplayService replay;
    private final byte[] keyDigest;

    public EventLabController(FaultInjector faults, ConsumerStrategy strategy, ConsumerMetrics metrics,
                              KafkaListenerEndpointRegistry registry, LabStateQueries queries,
                              SyntheticEventPublisher publisher, DltReplayService replay,
                              NotificationProperties properties) {
        this.faults = faults;
        this.strategy = strategy;
        this.metrics = metrics;
        this.registry = registry;
        this.queries = queries;
        this.publisher = publisher;
        this.replay = replay;
        String key = properties.perfLab().key();
        this.keyDigest = key == null || key.isBlank() ? null : sha256(key);
    }

    public record FaultRequest(String mode, Integer count) {
    }

    public record StrategyRequest(String strategy) {
    }

    public record SequenceRequest(UUID registrationId, List<Long> versions) {
    }

    @GetMapping("/state")
    public ResponseEntity<?> state(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("tables", queries.counts());
        body.put("listener", listenerState());
        body.put("strategy", strategy.current().name());
        Map<String, Object> fault = new LinkedHashMap<>();
        fault.put("mode", faults.mode().name());
        fault.put("remaining", faults.remaining());
        body.put("fault", fault);
        Map<String, Object> counters = new LinkedHashMap<>();
        for (ConsumerMetrics.Outcome outcome : ConsumerMetrics.Outcome.values()) {
            counters.put(outcome.name().toLowerCase(Locale.ROOT), (long) metrics.count(outcome));
        }
        body.put("counters", counters);
        return ResponseEntity.ok(body);
    }

    @PostMapping("/faults")
    public ResponseEntity<?> arm(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                 @RequestBody FaultRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        FaultMode mode;
        try {
            mode = FaultMode.valueOf(request.mode() == null ? "" : request.mode().toUpperCase(Locale.ROOT));
            faults.arm(mode, request.count() == null ? 1 : request.count());
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", "mode must be one of "
                    + List.of(FaultMode.values()) + " and count between 1 and 1000"));
        }
        return ResponseEntity.ok(Map.of("mode", faults.mode().name(), "remaining", faults.remaining()));
    }

    @PostMapping("/pause")
    public ResponseEntity<?> pause(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        container().pause();
        return ResponseEntity.ok(listenerState());
    }

    @PostMapping("/resume")
    public ResponseEntity<?> resume(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        container().resume();
        return ResponseEntity.ok(listenerState());
    }

    @PostMapping("/strategy")
    public ResponseEntity<?> setStrategy(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                         @RequestBody StrategyRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        try {
            strategy.set(ConsumerMode.valueOf(request.strategy() == null ? "" : request.strategy().toUpperCase(Locale.ROOT)));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", "strategy must be INBOX or UNSAFE_NO_INBOX"));
        }
        return ResponseEntity.ok(Map.of("strategy", strategy.current().name()));
    }

    @PostMapping("/publish")
    public ResponseEntity<?> publish(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                     @RequestParam(defaultValue = "1") int count,
                                     @RequestParam(defaultValue = "0") int duplicates,
                                     @RequestParam(defaultValue = "1") int schemaVersion) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        try {
            SyntheticEventPublisher.Published published = publisher.publishConfirmations(count, duplicates, schemaVersion);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("uniqueEvents", published.eventIds().size());
            body.put("physicalRecords", published.physicalRecords());
            body.put("eventIds", published.eventIds());
            return ResponseEntity.ok(body);
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "Kafka publication failed"));
        }
    }

    @PostMapping("/publish-sequence")
    public ResponseEntity<?> publishSequence(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                             @RequestBody SequenceRequest request) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        try {
            SyntheticEventPublisher.Published published =
                    publisher.publishVersions(request.registrationId(), request.versions());
            return ResponseEntity.ok(Map.of("physicalRecords", published.physicalRecords(),
                    "eventIds", published.eventIds()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "Kafka publication failed"));
        }
    }

    @PostMapping("/publish-poison")
    public ResponseEntity<?> publishPoison(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        String poisonKey = "lab-poison-" + UUID.randomUUID();
        try {
            publisher.publishPoison(poisonKey);
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "Kafka publication failed"));
        }
        return ResponseEntity.ok(Map.of("key", poisonKey));
    }

    @PostMapping("/replay")
    public ResponseEntity<?> replay(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                    @RequestParam int partition, @RequestParam long offset) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        try {
            return ResponseEntity.ok(Map.of("replayedFrom", replay.replay(partition, offset)));
        } catch (DltReplayService.ReplayRefusedException e) {
            return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(Map.of("error", e.getMessage()));
        } catch (IllegalStateException e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY).body(Map.of("error", "Kafka publication failed"));
        }
    }

    @GetMapping("/participation")
    public ResponseEntity<?> participation(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                           @RequestParam UUID groupEventId) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        return ResponseEntity.ok(queries.participation(groupEventId));
    }

    @PostMapping("/reset")
    public ResponseEntity<?> reset(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        queries.reset();
        return ResponseEntity.ok(queries.counts());
    }

    private MessageListenerContainer container() {
        MessageListenerContainer container = registry.getListenerContainer(RegistrationEventListener.LISTENER_ID);
        if (container == null) {
            throw new IllegalStateException("Listener container not found");
        }
        return container;
    }

    private Map<String, Object> listenerState() {
        MessageListenerContainer container = container();
        String state;
        if (!container.isRunning()) {
            state = "STOPPED";
        } else if (container.isContainerPaused()) {
            state = "PAUSED";
        } else if (container.isPauseRequested()) {
            state = "PAUSING";
        } else {
            state = "RUNNING";
        }
        Map<String, Object> listener = new LinkedHashMap<>();
        listener.put("state", state);
        listener.put("running", container.isRunning() && !container.isContainerPaused());
        return listener;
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
