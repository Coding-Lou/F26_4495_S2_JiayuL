package com.jay.outdoor.activity.perflab;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Lab-only scratch benchmark of experiment E18 (cost of the revision / outbox triggers and of
 * {@code REPLICA IDENTITY FULL}). Exists only when {@code activity.perf-lab.enabled=true}; protected by the same
 * shared-secret header as the other lab controllers; never routed by an ingress.
 *
 * <p>Everything happens in the dedicated schema {@value #SCHEMA}. The production tables are never altered:
 * the scratch tables are copies ({@code CREATE TABLE ... (LIKE ...)}) of {@code group_events},
 * {@code event_registrations} and {@code registration_domain_outbox}; the scratch cache outbox repeats the DDL of
 * migration V4; the trigger functions and triggers are read from the LIVE database
 * ({@code pg_get_functiondef}, {@code pg_get_triggerdef}) and recreated inside the schema, so the benchmark
 * cannot drift from the real definitions. The schema is not in any Debezium publication (publications are
 * {@code FOR TABLE public.group_events} and {@code public.registration_domain_outbox}), so nothing here reaches Kafka.
 *
 * <ul>
 *   <li>{@code POST /e18/setup}: drops (if present) and creates the scratch schema.</li>
 *   <li>{@code POST /e18/run?variant=&kind=&count=}: runs {@code count} separate transactions that replicate the
 *       statements of one registration (or one metadata update) and reports their latency (nanoTime around the
 *       transaction, as seen by this JVM) and the WAL bytes each one wrote (difference of
 *       {@code pg_current_wal_insert_lsn()} before and after).</li>
 *   <li>{@code POST /e18/teardown}: drops the scratch schema.</li>
 * </ul>
 */
@RestController
@RequestMapping("/internal/perf-lab/events/e18")
@ConditionalOnProperty(prefix = "activity.perf-lab", name = "enabled", havingValue = "true")
public class TriggerCostLabController {

    static final String SCHEMA = "perflab_e18";
    private static final String KEY_HEADER = "X-Perf-Lab-Key";
    private static final int MAX_COUNT = 5_000;
    private static final long MAX_WALL_MS = 50_000;
    static final List<String> VARIANTS = List.of("BARE", "OUTBOX", "TRIGGERS", "FULL");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final byte[] keyDigest;
    private final Object lock = new Object();
    private volatile UUID scratchEventId;

    public TriggerCostLabController(JdbcTemplate jdbc, PlatformTransactionManager transactionManager,
                                    @Value("${activity.perf-lab.key:}") String key) {
        this.jdbc = jdbc;
        this.tx = new TransactionTemplate(transactionManager);
        this.keyDigest = key == null || key.isBlank() ? null : sha256(key);
    }

    @PostMapping("/setup")
    public ResponseEntity<?> setup(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        synchronized (lock) {
            dropSchema();
            jdbc.execute("CREATE SCHEMA " + SCHEMA);
            jdbc.execute("CREATE TABLE " + SCHEMA + ".group_events (LIKE public.group_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)");
            jdbc.execute("CREATE TABLE " + SCHEMA + ".event_registrations (LIKE public.event_registrations INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)");
            jdbc.execute("CREATE TABLE " + SCHEMA + ".registration_domain_outbox (LIKE public.registration_domain_outbox INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES)");
            // V4 DDL, repeated (BIGSERIAL gives the scratch table its own sequence).
            jdbc.execute("CREATE TABLE " + SCHEMA + ".cache_invalidation_outbox ("
                    + "id BIGSERIAL PRIMARY KEY, resource_type VARCHAR(32) NOT NULL, resource_id UUID NOT NULL, revision BIGINT NOT NULL, "
                    + "created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT clock_timestamp(), published_at TIMESTAMP WITH TIME ZONE)");
            jdbc.execute("CREATE INDEX idx_cache_outbox_unpublished ON " + SCHEMA + ".cache_invalidation_outbox (id) WHERE published_at IS NULL");
            jdbc.execute("CREATE INDEX idx_cache_outbox_published ON " + SCHEMA + ".cache_invalidation_outbox (published_at) WHERE published_at IS NOT NULL");

            // The live trigger definitions of public.group_events, rewritten into the scratch schema.
            List<Map<String, Object>> triggers = jdbc.queryForList(
                    "SELECT tgname, pg_get_triggerdef(oid) AS def FROM pg_trigger "
                            + "WHERE tgrelid = 'public.group_events'::regclass AND NOT tgisinternal ORDER BY tgname");
            List<String> recreated = new ArrayList<>();
            for (Map<String, Object> t : triggers) {
                String def = (String) t.get("def");
                String function = functionOf(def);
                String fnDef = jdbc.queryForObject("SELECT pg_get_functiondef(?::regproc)", String.class, "public." + function);
                jdbc.execute(scratchFunction(fnDef, function));
                jdbc.execute("ALTER FUNCTION " + SCHEMA + "." + function + "() SET search_path = " + SCHEMA + ", pg_catalog");
                jdbc.execute(scratchTrigger(def));
                recreated.add(t.get("tgname") + " -> " + function);
            }
            UUID id = UUID.randomUUID();
            Instant now = Instant.now();
            jdbc.update("INSERT INTO " + SCHEMA + ".group_events (id, organizer_subject, trail_id, title, description, capacity, starts_at, ends_at, status, seats_taken, registration_opens_at, registration_closes_at) "
                            + "VALUES (?, 'perflab-e18', ?, 'ED-e18 scratch', 'scratch', 100000000, ?, ?, 'OPEN', 0, ?, ?)",
                    id, UUID.randomUUID(), ts(now.plus(2, ChronoUnit.DAYS)), ts(now.plus(3, ChronoUnit.DAYS)), ts(now.minus(1, ChronoUnit.HOURS)), ts(now.plus(1, ChronoUnit.DAYS)));
            scratchEventId = id;
            // The seed insert fired the AFTER INSERT trigger: start every variant from empty outboxes.
            jdbc.execute("TRUNCATE " + SCHEMA + ".cache_invalidation_outbox");
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("schema", SCHEMA);
            body.put("triggersRecreatedFromLiveDefinitions", recreated);
            body.put("liveReplicaIdentityOfGroupEvents", replicaIdentity("public.group_events"));
            body.put("scratchEventId", id.toString());
            return ResponseEntity.ok(body);
        }
    }

    @PostMapping("/run")
    public ResponseEntity<?> run(@RequestHeader(value = KEY_HEADER, required = false) String key,
                                 @RequestParam String variant,
                                 @RequestParam(defaultValue = "registration") String kind,
                                 @RequestParam int count,
                                 @RequestParam(defaultValue = "50") int warmup,
                                 @RequestParam(defaultValue = "false") boolean samples) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        String v = variant.toUpperCase(Locale.ROOT);
        String k = kind.toLowerCase(Locale.ROOT);
        if (!VARIANTS.contains(v) || !(k.equals("registration") || k.equals("metadata")) || count < 1 || count > MAX_COUNT || warmup < 0 || warmup > 1_000) {
            return ResponseEntity.badRequest().body(Map.of("error", "variant must be one of " + VARIANTS + ", kind registration|metadata, count 1.." + MAX_COUNT));
        }
        synchronized (lock) {
            UUID eventId = scratchEventId;
            if (eventId == null || !schemaExists()) {
                return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of("error", "scratch schema not set up: call /e18/setup first"));
            }
            boolean triggersOn = !v.equals("BARE") && !v.equals("OUTBOX");
            boolean fullIdentity = v.equals("FULL");
            boolean domainOutbox = !v.equals("BARE") && k.equals("registration");
            jdbc.execute("ALTER TABLE " + SCHEMA + ".group_events " + (triggersOn ? "ENABLE" : "DISABLE") + " TRIGGER USER");
            jdbc.execute("ALTER TABLE " + SCHEMA + ".group_events REPLICA IDENTITY " + (fullIdentity ? "FULL" : "DEFAULT"));
            long beforeRevision = longOf("SELECT revision FROM " + SCHEMA + ".group_events WHERE id = ?", eventId);
            long beforeCacheRows = longOf("SELECT count(*) FROM " + SCHEMA + ".cache_invalidation_outbox");
            long beforeDomainRows = longOf("SELECT count(*) FROM " + SCHEMA + ".registration_domain_outbox");
            long beforeSeats = longOf("SELECT seats_taken FROM " + SCHEMA + ".group_events WHERE id = ?", eventId);
            long total = warmup + count;
            long[] nanos = new long[count];
            long[] wal = new long[count];
            int done = 0;
            long wallStart = System.nanoTime();
            long walAll0 = lsn();
            for (long i = 0; i < total; i++) {
                if ((System.nanoTime() - wallStart) / 1_000_000 > MAX_WALL_MS) {
                    break;
                }
                long w0 = lsn();
                long t0 = System.nanoTime();
                if (k.equals("registration")) {
                    registrationTransaction(eventId, domainOutbox);
                } else {
                    metadataTransaction(eventId);
                }
                long t1 = System.nanoTime();
                long w1 = lsn();
                if (i >= warmup) {
                    nanos[done] = t1 - t0;
                    wal[done] = w1 - w0;
                    done++;
                }
            }
            long walAll1 = lsn();
            long wallMs = (System.nanoTime() - wallStart) / 1_000_000;
            long[] n = Arrays.copyOf(nanos, done);
            long[] w = Arrays.copyOf(wal, done);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("variant", v);
            body.put("kind", k);
            body.put("requested", count);
            body.put("measured", done);
            body.put("warmup", warmup);
            body.put("wallMs", wallMs);
            body.put("triggersEnabled", triggersOn);
            body.put("replicaIdentity", replicaIdentity(SCHEMA + ".group_events"));
            body.put("domainOutboxInsert", domainOutbox);
            body.put("statementsPerTransaction", k.equals("registration") ? (domainOutbox ? 4 : 3) : 1);
            body.put("latencyMs", Map.of("p50", ms(percentile(n, 50)), "p95", ms(percentile(n, 95)), "p99", ms(percentile(n, 99)), "mean", ms(mean(n)), "max", ms(percentile(n, 100)), "min", ms(percentile(n, 0))));
            body.put("walBytesPerTransaction", Map.of("p50", percentile(w, 50), "p95", percentile(w, 95), "p99", percentile(w, 99), "mean", mean(w), "max", percentile(w, 100), "sumOfMeasured", Arrays.stream(w).sum()));
            body.put("walBytesWholeLoop", walAll1 - walAll0);
            if (samples) {
                // Raw per-transaction values (microseconds and WAL bytes), so the lab can run its own statistics.
                body.put("latencyMicros", Arrays.stream(n).map(x -> x / 1_000).boxed().toList());
                body.put("walBytes", Arrays.stream(w).boxed().toList());
            }
            body.put("rowsAfter", Map.of(
                    "revisionDelta", longOf("SELECT revision FROM " + SCHEMA + ".group_events WHERE id = ?", eventId) - beforeRevision,
                    "seatsTakenDelta", longOf("SELECT seats_taken FROM " + SCHEMA + ".group_events WHERE id = ?", eventId) - beforeSeats,
                    "cacheOutboxRowsDelta", longOf("SELECT count(*) FROM " + SCHEMA + ".cache_invalidation_outbox") - beforeCacheRows,
                    "domainOutboxRowsDelta", longOf("SELECT count(*) FROM " + SCHEMA + ".registration_domain_outbox") - beforeDomainRows,
                    "transactionsRun", (long) Math.min(total, done + warmup)));
            return ResponseEntity.ok(body);
        }
    }

    @PostMapping("/teardown")
    public ResponseEntity<?> teardown(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        synchronized (lock) {
            dropSchema();
            scratchEventId = null;
            return ResponseEntity.ok(Map.of("schema", SCHEMA, "exists", schemaExists()));
        }
    }

    @GetMapping("/state")
    public ResponseEntity<?> state(@RequestHeader(value = KEY_HEADER, required = false) String key) {
        ResponseEntity<Void> refusal = refuse(key);
        if (refusal != null) {
            return refusal;
        }
        return ResponseEntity.ok(Map.of("schema", SCHEMA, "exists", schemaExists(),
                "liveReplicaIdentityOfGroupEvents", replicaIdentity("public.group_events")));
    }

    // ------------------------------------------------------------------------------------------ transactions

    /** The statements of RegistrationFulfillmentService.fulfill in one transaction (insert PENDING, reserve seat, confirm, domain outbox row). */
    private void registrationTransaction(UUID eventId, boolean domainOutbox) {
        UUID registrationId = UUID.randomUUID();
        OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC).truncatedTo(ChronoUnit.MICROS);
        tx.executeWithoutResult(status -> {
            jdbc.update("INSERT INTO " + SCHEMA + ".event_registrations (id, participant_subject, event_id, status, created_at, updated_at) VALUES (?, ?, ?, 'PENDING', ?, ?)",
                    registrationId, "lab-subject-" + registrationId, eventId, now, now);
            jdbc.update("UPDATE " + SCHEMA + ".group_events SET seats_taken = seats_taken + 1, updated_at = ? WHERE id = ? AND status = 'OPEN' "
                    + "AND seats_taken < capacity AND registration_opens_at <= ? AND ? < registration_closes_at", now, eventId, now, now);
            jdbc.update("UPDATE " + SCHEMA + ".event_registrations SET status = 'CONFIRMED', updated_at = ? WHERE id = ?", now, registrationId);
            if (domainOutbox) {
                UUID logicalId = UUID.randomUUID();
                String envelope = "{\"eventId\":\"" + logicalId + "\",\"eventType\":\"RegistrationConfirmed\",\"aggregateType\":\"Registration\","
                        + "\"aggregateId\":\"" + registrationId + "\",\"aggregateVersion\":1,\"occurredAt\":\"" + now.toInstant() + "\","
                        + "\"schemaVersion\":1,\"correlationId\":\"" + UUID.randomUUID() + "\",\"causationId\":null,"
                        + "\"payload\":{\"registrationId\":\"" + registrationId + "\",\"groupEventId\":\"" + eventId
                        + "\",\"participantRef\":\"lab-e18\",\"status\":\"CONFIRMED\"}}";
                jdbc.update("INSERT INTO " + SCHEMA + ".registration_domain_outbox (id, aggregatetype, aggregateid, type, payload, aggregate_version, schema_version, occurred_at) "
                        + "VALUES (?, 'Registration', ?, 'RegistrationConfirmed', CAST(? AS jsonb), 1, 1, ?)", logicalId, registrationId.toString(), envelope, now);
            }
        });
    }

    /** One metadata change (title), the same kind of statement as the lab's /touch endpoint. */
    private void metadataTransaction(UUID eventId) {
        tx.executeWithoutResult(status -> jdbc.update("UPDATE " + SCHEMA + ".group_events SET title = left(split_part(title, ' [touch ', 1), 140) || ' [touch ' || floor(random() * 1000000000)::bigint || ']' WHERE id = ?", eventId));
    }

    // ------------------------------------------------------------------------------------------ helpers

    private long lsn() {
        Long v = jdbc.queryForObject("SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), '0/0')::bigint", Long.class);
        return v == null ? 0 : v;
    }

    private long longOf(String sql, Object... args) {
        Long v = jdbc.queryForObject(sql, Long.class, args);
        return v == null ? 0 : v;
    }

    private boolean schemaExists() {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = ?)", Boolean.class, SCHEMA));
    }

    private void dropSchema() {
        jdbc.execute("DROP SCHEMA IF EXISTS " + SCHEMA + " CASCADE");
    }

    private String replicaIdentity(String table) {
        String c = jdbc.queryForObject("SELECT relreplident::text FROM pg_class WHERE oid = ?::regclass", String.class, table);
        return switch (c == null ? "?" : c) {
            case "d" -> "DEFAULT";
            case "f" -> "FULL";
            case "n" -> "NOTHING";
            case "i" -> "INDEX";
            default -> c;
        };
    }

    private static OffsetDateTime ts(Instant i) {
        return i.atOffset(ZoneOffset.UTC);
    }

    private static final Pattern FUNCTION_IN_TRIGGER = Pattern.compile("EXECUTE FUNCTION (?:[A-Za-z0-9_]+\\.)?([A-Za-z0-9_]+)\\(\\)");

    /** The function name a pg_get_triggerdef text executes. Pure; tested. */
    static String functionOf(String triggerDef) {
        Matcher m = FUNCTION_IN_TRIGGER.matcher(triggerDef);
        if (!m.find()) {
            throw new IllegalStateException("trigger definition without EXECUTE FUNCTION");
        }
        return m.group(1);
    }

    /** A pg_get_functiondef text of public.NAME moved into the scratch schema. Pure; tested. */
    static String scratchFunction(String liveDefinition, String name) {
        String head = "CREATE OR REPLACE FUNCTION public." + name + "(";
        if (!liveDefinition.startsWith(head)) {
            throw new IllegalStateException("unexpected function definition for " + name);
        }
        return "CREATE OR REPLACE FUNCTION " + SCHEMA + "." + name + "(" + liveDefinition.substring(head.length());
    }

    /** A pg_get_triggerdef text of a trigger on public.group_events moved onto the scratch table and function. Pure; tested. */
    static String scratchTrigger(String liveDefinition) {
        String onTable = " ON public.group_events ";
        if (!liveDefinition.contains(onTable)) {
            throw new IllegalStateException("trigger is not on public.group_events");
        }
        String moved = liveDefinition.replace(onTable, " ON " + SCHEMA + ".group_events ");
        Matcher m = FUNCTION_IN_TRIGGER.matcher(moved);
        return m.replaceFirst("EXECUTE FUNCTION " + SCHEMA + ".$1()");
    }

    /** Nearest-rank percentile (0 = minimum, 100 = maximum) of a copy of the values; 0 for an empty array. Pure; tested. */
    static long percentile(long[] values, double p) {
        if (values.length == 0) {
            return 0;
        }
        long[] s = values.clone();
        Arrays.sort(s);
        if (p <= 0) {
            return s[0];
        }
        int rank = (int) Math.ceil(p / 100.0 * s.length);
        return s[Math.min(s.length, Math.max(1, rank)) - 1];
    }

    static double mean(long[] values) {
        return values.length == 0 ? 0 : Arrays.stream(values).asDoubleStream().sum() / values.length;
    }

    private static double ms(double nanos) {
        return Math.round(nanos / 1_000.0) / 1_000.0;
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
