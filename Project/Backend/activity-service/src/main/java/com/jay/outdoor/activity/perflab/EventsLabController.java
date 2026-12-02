package com.jay.outdoor.activity.perflab;

import com.jay.outdoor.activity.cdc.CdcMetrics;
import com.jay.outdoor.activity.readcache.ReadCacheProperties;
import jakarta.annotation.PreDestroy;
import org.apache.kafka.clients.producer.ProducerConfig;
import org.apache.kafka.common.serialization.StringSerializer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.kafka.autoconfigure.KafkaProperties;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.kafka.core.DefaultKafkaProducerFactory;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * Lab-only endpoints of the event-driven experiments. Exists only when {@code activity.perf-lab.enabled=true};
 * protected by the same shared-secret header as {@link CacheLabController}; never routed by an ingress.
 *
 * <ul>
 *   <li>{@code GET  /cdc/state}: counters of the CDC cache consumer and the invalidation mode.</li>
 *   <li>{@code POST /dual-write?count=N&failEveryNth=K} (experiment E14, the UNSAFE BASELINE): for each of
 *       N synthetic rows, commit the row and THEN send it to Kafka topic {@code events.LabDirect} directly.
 *       Every K-th row skips the send to simulate a crash between commit and publish: those rows are
 *       committed and never published, which is exactly the dual-write defect.</li>
 *   <li>{@code POST /outbox-variant?count=N&failEveryNth=K} (E14, the safe variant): the same synthetic rows,
 *       each committed together with a row of {@code registration_domain_outbox} (aggregate type
 *       {@code LabOutbox}, routed by Debezium to {@code events.LabOutbox}). For every K-th row the simulated
 *       failure happens after the commit and the application does nothing more, because delivery is
 *       Debezium's job: the row is still delivered.</li>
 * </ul>
 * <ul>
 *   <li>{@code GET  /clock}: this JVM's wall clock, so the lab can estimate its own clock offset.</li>
 *   <li>{@code POST /touch/{id}} (E01, E11): changes the title of a SYNTHETIC event (title starting {@code ED-} or
 *       {@code Perf-Lab }; anything else is 400) in one autocommit statement and returns the new revision and the
 *       commit-time bounds, so the lab knows when the change committed without reading any cache.</li>
 *   <li>{@code POST /rollback-tx?id=..&holdMs=..} (E02): in ONE transaction updates the synthetic event's title AND inserts
 *       a {@code registration_domain_outbox} row (aggregate type {@code Registration}, random aggregate id, a valid
 *       envelope), optionally holds the transaction open (at most 5000 ms) and then ROLLS IT BACK. Nothing is ever
 *       committed; the response says what was done and what the database shows afterwards.</li>
 * </ul>
 * These paths write only the lab table {@code perflab_e14_business} (created with CREATE TABLE IF NOT EXISTS on
 * first use; never by a Flyway migration) and, for the outbox variant, {@code LabOutbox} outbox rows. They never
 * touch {@code event_registrations} or {@code group_events}, and exist only behind the lab flag.
 */
@RestController
@RequestMapping("/internal/perf-lab/events")
@ConditionalOnProperty(prefix = "activity.perf-lab", name = "enabled", havingValue = "true")
public class EventsLabController {

    private static final String KEY_HEADER = "X-Perf-Lab-Key";
    static final String DIRECT_TOPIC = "events.LabDirect";
    static final String OUTBOX_AGGREGATE = "LabOutbox";
    private static final int MAX_COUNT = 100_000;
    private static final int MAX_LISTED_IDS = 1_000;

    private final ObjectProvider<CdcMetrics> cdcMetrics;
    private final ReadCacheProperties cacheProperties;
    private final ObjectProvider<KafkaProperties> kafkaProperties;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final byte[] keyDigest;
    private volatile boolean tableReady;
    private volatile KafkaTemplate<String, String> directTemplate;

    public EventsLabController(ObjectProvider<CdcMetrics> cdcMetrics, ReadCacheProperties cacheProperties,
                               ObjectProvider<KafkaProperties> kafkaProperties, JdbcTemplate jdbc,
                               PlatformTransactionManager transactionManager,
                               @Value("${activity.perf-lab.key:}") String key) {
        this.cdcMetrics = cdcMetrics;
        this.cacheProperties = cacheProperties;
        this.kafkaProperties = kafkaProperties;
        this.jdbc = jdbc;
        this.tx = new TransactionTemplate(transactionManager);
        this.keyDigest = key == null || key.isBlank() ? null : sha256(key);
    }

    @GetMapping("/cdc/state")
    public ResponseEntity<?> cdcState(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("invalidationMode", cacheProperties.invalidation().mode().name());
        CdcMetrics metrics = cdcMetrics.getIfAvailable();
        body.put("consumerPresent", metrics != null);
        if (metrics != null) {
            body.put("counters", metrics.counters());
        }
        return ResponseEntity.ok(body);
    }

    @PostMapping("/dual-write")
    public ResponseEntity<?> dualWrite(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                       @RequestParam int count,
                                       @RequestParam(defaultValue = "0") int failEveryNth) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        if (count < 1 || count > MAX_COUNT || failEveryNth < 0) {
            return ResponseEntity.badRequest().build();
        }
        ensureTable();
        KafkaTemplate<String, String> kafka = directTemplate();
        List<String> skipped = new ArrayList<>();
        int committed = 0;
        int sent = 0;
        int sendFailures = 0;
        for (int i = 1; i <= count; i++) {
            UUID id = UUID.randomUUID();
            tx.executeWithoutResult(status -> jdbc.update(
                    "INSERT INTO perflab_e14_business (id, variant) VALUES (?, 'DUAL_WRITE')", id));
            committed++;
            if (failEveryNth > 0 && i % failEveryNth == 0) {
                skipped.add(id.toString());         // "crash" between commit and publish: the row is committed, never sent
                continue;
            }
            try {
                kafka.send(DIRECT_TOPIC, id.toString(), json(id, i)).get(10, TimeUnit.SECONDS);
                sent++;
            } catch (Exception e) {
                sendFailures++;
                skipped.add(id.toString());
            }
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("variant", "DUAL_WRITE");
        body.put("topic", DIRECT_TOPIC);
        body.put("committed", committed);
        body.put("sent", sent);
        body.put("sendFailures", sendFailures);
        body.put("committedButNeverSent", skipped.size());
        body.put("committedButNeverSentIds", skipped.size() > MAX_LISTED_IDS ? skipped.subList(0, MAX_LISTED_IDS) : skipped);
        return ResponseEntity.ok(body);
    }

    @PostMapping("/outbox-variant")
    public ResponseEntity<?> outboxVariant(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                           @RequestParam int count,
                                           @RequestParam(defaultValue = "0") int failEveryNth) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        if (count < 1 || count > MAX_COUNT || failEveryNth < 0) {
            return ResponseEntity.badRequest().build();
        }
        ensureTable();
        List<String> failureInjected = new ArrayList<>();
        int committed = 0;
        for (int i = 1; i <= count; i++) {
            UUID id = UUID.randomUUID();
            UUID eventId = UUID.randomUUID();
            String payload = json(id, i);
            tx.executeWithoutResult(status -> {
                jdbc.update("INSERT INTO perflab_e14_business (id, variant) VALUES (?, 'OUTBOX')", id);
                jdbc.update("""
                        INSERT INTO registration_domain_outbox
                            (id, aggregatetype, aggregateid, type, payload, aggregate_version, schema_version, occurred_at)
                        VALUES (?, ?, ?, 'LabEvent', CAST(? AS jsonb), 1, 1, now())""",
                        eventId, OUTBOX_AGGREGATE, id.toString(), payload);
            });
            committed++;
            if (failEveryNth > 0 && i % failEveryNth == 0) {
                // The same crash after commit as in the dual write. Nothing is lost: the outbox row is
                // committed and delivery belongs to Debezium, not to this code. Nothing more to do here.
                failureInjected.add(id.toString());
            }
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("variant", "OUTBOX");
        body.put("topic", "events." + OUTBOX_AGGREGATE);
        body.put("committed", committed);
        body.put("outboxRows", committed);
        body.put("failureInjectedAfterCommit", failureInjected.size());
        body.put("failureInjectedIds", failureInjected.size() > MAX_LISTED_IDS ? failureInjected.subList(0, MAX_LISTED_IDS) : failureInjected);
        return ResponseEntity.ok(body);
    }

    private static final int MAX_HOLD_MS = 5_000;
    private static final String SYNTHETIC_GUARD = "(title LIKE 'ED-%' OR title LIKE 'Perf-Lab %')";

    @GetMapping("/clock")
    public ResponseEntity<?> clock(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        return ResponseEntity.ok(Map.of("nowMs", System.currentTimeMillis()));
    }

    @PostMapping("/touch/{id}")
    public ResponseEntity<?> touch(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                   @PathVariable UUID id) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        String sql = "UPDATE group_events SET title = left(split_part(title, ' [touch ', 1), 140) || ' [touch ' || floor(random() * 1000000000)::bigint || ']' "
                + "WHERE id = ? AND " + SYNTHETIC_GUARD
                + " RETURNING revision, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS statement_clock_ms";
        List<Map<String, Object>> rows = tx.execute(status -> jdbc.queryForList(sql, id));
        long afterCommitMs = System.currentTimeMillis();
        if (rows == null || rows.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "not a synthetic event (title must start with ED- or Perf-Lab ) or unknown id"));
        }
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", id.toString());
        body.put("revision", ((Number) rows.get(0).get("revision")).longValue());
        // The commit happened after the statement clock and before this response was assembled.
        body.put("statementClockMs", ((Number) rows.get(0).get("statement_clock_ms")).longValue());
        body.put("afterCommitMs", afterCommitMs);
        body.put("serverNowMs", System.currentTimeMillis());
        return ResponseEntity.ok(body);
    }

    @PostMapping("/rollback-tx")
    public ResponseEntity<?> rollbackTx(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                        @RequestParam UUID id,
                                        @RequestParam(defaultValue = "0") int holdMs) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        if (holdMs < 0 || holdMs > MAX_HOLD_MS) {
            return ResponseEntity.badRequest().body(Map.of("error", "holdMs must be between 0 and " + MAX_HOLD_MS));
        }
        Boolean synthetic = jdbc.queryForObject(
                "SELECT count(*) > 0 FROM group_events WHERE id = ? AND " + SYNTHETIC_GUARD, Boolean.class, id);
        if (!Boolean.TRUE.equals(synthetic)) {
            return ResponseEntity.badRequest().body(Map.of("error", "not a synthetic event (title must start with ED- or Perf-Lab ) or unknown id"));
        }
        UUID aggregateId = UUID.randomUUID();
        UUID outboxId = UUID.randomUUID();
        UUID eventId = UUID.randomUUID();
        String envelope = "{\"eventId\":\"" + eventId + "\",\"eventType\":\"RegistrationConfirmed\",\"aggregateType\":\"Registration\","
                + "\"aggregateId\":\"" + aggregateId + "\",\"aggregateVersion\":1,\"occurredAt\":\"" + Instant.now() + "\","
                + "\"schemaVersion\":1,\"correlationId\":\"" + UUID.randomUUID() + "\",\"causationId\":null,"
                + "\"payload\":{\"registrationId\":\"" + aggregateId + "\",\"groupEventId\":\"" + id
                + "\",\"participantRef\":\"lab-rollback\",\"status\":\"CONFIRMED\"}}";
        Map<String, Object> inside = new LinkedHashMap<>();
        Long startedMs = System.currentTimeMillis();
        tx.execute(status -> {
            int updated = jdbc.update("UPDATE group_events SET title = left(split_part(title, ' [rollback ', 1), 140) || ' [rollback ' || floor(random() * 1000000000)::bigint || ']' WHERE id = ? AND "
                    + SYNTHETIC_GUARD, id);
            jdbc.update("""
                    INSERT INTO registration_domain_outbox
                        (id, aggregatetype, aggregateid, type, payload, aggregate_version, schema_version, occurred_at)
                    VALUES (?, 'Registration', ?, 'RegistrationConfirmed', CAST(? AS jsonb), 1, 1, now())""",
                    outboxId, aggregateId.toString(), envelope);
            inside.put("updatedRows", updated);
            inside.put("revisionInsideTransaction", jdbc.queryForObject("SELECT revision FROM group_events WHERE id = ?", Long.class, id));
            inside.put("outboxRowsInsideTransaction", jdbc.queryForObject(
                    "SELECT count(*) FROM registration_domain_outbox WHERE aggregateid = ?", Long.class, aggregateId.toString()));
            if (holdMs > 0) {
                try {
                    Thread.sleep(holdMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            status.setRollbackOnly();                // the whole point: nothing of this is ever committed
            return null;
        });
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("groupEventId", id.toString());
        body.put("aggregateId", aggregateId.toString());
        body.put("outboxId", outboxId.toString());
        body.put("logicalEventId", eventId.toString());
        body.put("startedMs", startedMs);
        body.put("heldMs", holdMs);
        body.put("rolledBackAtMs", System.currentTimeMillis());
        body.putAll(inside);
        body.put("rolledBack", true);
        body.put("outboxRowsAfterRollback", jdbc.queryForObject(
                "SELECT count(*) FROM registration_domain_outbox WHERE aggregateid = ?", Long.class, aggregateId.toString()));
        body.put("revisionAfterRollback", jdbc.queryForObject("SELECT revision FROM group_events WHERE id = ?", Long.class, id));
        return ResponseEntity.ok(body);
    }

    private void ensureTable() {
        if (!tableReady) {
            // Lab-only DDL, deliberately not in a Flyway migration.
            jdbc.execute("""
                    CREATE TABLE IF NOT EXISTS perflab_e14_business (
                        id UUID PRIMARY KEY,
                        variant TEXT NOT NULL,
                        created_at TIMESTAMPTZ NOT NULL DEFAULT now())""");
            tableReady = true;
        }
    }

    private static String json(UUID id, int sequence) {
        return "{\"id\":\"" + id + "\",\"sequence\":" + sequence + ",\"at\":\"" + Instant.now() + "\"}";
    }

    private synchronized KafkaTemplate<String, String> directTemplate() {
        if (directTemplate == null) {
            KafkaProperties properties = kafkaProperties.getObject();
            Map<String, Object> props = new HashMap<>(properties.buildProducerProperties());
            props.put(ProducerConfig.ACKS_CONFIG, "all");
            props.put(ProducerConfig.ENABLE_IDEMPOTENCE_CONFIG, true);
            props.put(ProducerConfig.MAX_BLOCK_MS_CONFIG, 10_000);
            props.put(ProducerConfig.REQUEST_TIMEOUT_MS_CONFIG, 10_000);
            props.put(ProducerConfig.DELIVERY_TIMEOUT_MS_CONFIG, 20_000);
            directTemplate = new KafkaTemplate<>(
                    new DefaultKafkaProducerFactory<>(props, new StringSerializer(), new StringSerializer()));
        }
        return directTemplate;
    }

    @PreDestroy
    void close() {
        if (directTemplate != null) {
            directTemplate.destroy();
        }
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
