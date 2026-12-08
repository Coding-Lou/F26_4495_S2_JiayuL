# Event-driven architecture: Kafka, Debezium CDC, transactional outbox and inbox

Branch `Dev_Event_Driven_Architecture` (from `main` `9d4b42c`). This is an independent engineering project on a developer laptop. Every number in it comes from a recorded Performance Lab run (`perf-lab/recorded/`) and describes that run only; nothing here is a historical production result.

Language note: the brief for this phase asked for Chinese documents, while an earlier instruction in the same project said to write everything in English. This document set is written in English; a translation can be produced on request.

---

# Part I. Starting point, decisions and contracts

## 1. The starting architecture (verified from the repository)

| Area | What exists at `9d4b42c` |
|---|---|
| Registration admission | Redis Lua script decides atomically (seat counter, admitted set, duplicate check). Authoritative; unchanged by this phase. |
| Internal work queue | Redis Streams, consumer group, retries, pending reclaim, dead letter, compensation (`GroupEventRegistrationConsumer`, `RegistrationFulfillmentService`). Unchanged. |
| Source of truth | PostgreSQL `activity_db`: `group_events` (with `revision`, trigger-maintained), `event_registrations`, `cache_invalidation_outbox`. Migrations V1 to V4. |
| Read cache | L0 request scope, L1 Caffeine, L2 Redis, L3 PostgreSQL; local and distributed single-flight; version-fenced population (`rc-populate.lua`); invalidation by a polling relay (`CacheInvalidationRelay`, 200 ms) that applies `rc-invalidate.lua`, invalidates local L1 and publishes on Redis Pub/Sub; `L1Reconciler` anti-entropy; L1 TTL 15 s as the final bound. |
| Messaging | **None.** No Kafka, SQS, RabbitMQ or Debezium anywhere in the repository. |
| Registration write paths | Confirmation: `RegistrationFulfillmentService.fulfill` (one `TransactionTemplate`: insert registration, `tryReserveSeat`, `confirm`). Cancellation: `EventRegistrationService.cancel` (one `TransactionTemplate`: `tryCancelRegistration`, `tryReleaseSeat`). Compensation: `recordFailure` (status FAILED, never CONFIRMED). |
| Revision semantics | `group_events.revision` bumps only when cacheable metadata changes (not for `seats_taken` or `updated_at`); an AFTER trigger writes `cache_invalidation_outbox` in the same transaction. |

Existing cache guarantees (unchanged): bounded staleness, never strong consistency; cached data never authorizes a registration.

## 2. Two pipelines, two different abstractions

**Pipeline A, CDC cache invalidation.** A raw *change record* of a table row: "row X now has revision R". It is a technical fact about storage, produced for every committed change of the captured table whether or not anyone cares. It is consumed only by the cache, which needs only `(id, revision)`.

**Pipeline B, domain events.** An explicit *business fact* chosen by the application: "registration R was confirmed". The application decides when it happens, what it means, what it contains and how it is versioned; it survives refactoring of tables. Debezium is only the transport (Outbox Event Router).

Raw CDC leaks the table schema to every consumer and cannot express intent (a row update can mean many things); a domain outbox costs an extra insert and an explicit contract. We use CDC where the consumer genuinely needs "the row changed" (cache invalidation) and the outbox where consumers need "what happened" (downstream business processing).

## 3. Architecture decision records

Each record: context, alternatives, decision, trade-offs, failure modes, operations, verification.

### ADR-1 Redis Streams versus Kafka
- **Context.** Registration fulfillment is an internal, single-service work queue with consumer-group semantics already implemented and verified (retry, pending reclaim, dead letter, compensation).
- **Alternatives.** Replace the stream by Kafka; keep both; use Kafka only across services.
- **Decision.** Keep Redis Streams as the internal work queue. Kafka is the cross-service domain-event and CDC transport.
- **Trade-offs.** Two technologies; but each does what it is good at, and the critical admission path gains no dependency on Kafka.
- **Failure modes.** Kafka down: registrations still admit and fulfil; domain events wait in PostgreSQL (outbox) and flow later.
- **Operations.** Two things to monitor; documented in the runbook.
- **Verification.** E17 (registration correctness while Kafka or Debezium is down).

### ADR-2 Polling outbox relay versus Debezium CDC (cache invalidation)
- **Context.** The relay polls `cache_invalidation_outbox` every 200 ms per replica (about 5 statements/s per replica when idle).
- **Alternatives.** Keep the relay; CDC of `group_events` through Debezium and Kafka; both during migration.
- **Decision.** Implement CDC as an alternative, selectable invalidation mode (`OUTBOX_RELAY`, `CDC`, `BOTH`), keep the relay as verified fallback and comparison mode, never claim CDC is faster or cheaper without E15.
- **Trade-offs.** CDC removes polling and reads the WAL, but adds Kafka, Connect, a replication slot and an operational surface.
- **Failure modes.** Connector down: invalidation stops (relay mode is unaffected); WAL accumulates behind the slot; bounded staleness falls back to the L1 TTL and the anti-entropy sweep.
- **Verification.** E01, E08, E09, E10, E11, E15.

### ADR-3 Raw table CDC versus explicit domain outbox events
See section 2. CDC for cache invalidation of `group_events`; domain outbox (`registration_domain_outbox`) for registration lifecycle facts. The two outboxes are separate tables with separate connectors, topics and slots.

### ADR-4 Consumer-group semantics versus broadcast invalidation
- **Context.** A Kafka consumer group delivers each record to *one* member; invalidation must reach the Caffeine of *every* replica.
- **Decision.** One shared consumer group (`cache-invalidation`) processes each CDC record once; that instance advances the Redis fence (Lua, monotonic), removes the L2 entry and publishes on Redis Pub/Sub; every replica's existing `CacheInvalidationSubscriber` clears its own L1. Unique consumer-group-per-replica would also broadcast, but multiplies Kafka reads and loses ordered, once-per-group processing of fence advancement.
- **Failure modes.** Lost Pub/Sub message: healed by `L1Reconciler` (3 s) and bounded by the L1 TTL (15 s).
- **Verification.** E11.

### ADR-5 Database constraints versus distributed locks for consumer idempotency
- **Decision.** The final correctness boundary is a PostgreSQL `PRIMARY KEY (consumer, event_id)` on the inbox, written in the same transaction as the business effect. No Redis lock, in-memory set or pre-check is relied on.
- **Trade-offs.** One extra insert per event; fully correct under concurrent duplicate delivery.
- **Verification.** E04, E05, E06, concurrent inbox insert tests.

### ADR-6 At-least-once delivery versus effectively-once business effects
- **Decision.** Delivery is at-least-once (the outbox, Debezium and Kafka can each redeliver). Business effects are effectively once because of the inbox and per-aggregate version guards. We do **not** claim global exactly-once.
- **Verification.** Independent counts of outbox rows, physical Kafka records, unique logical events, inbox rows and persisted effects (section 17 of the brief).

### ADR-7 Partition ordering versus global ordering
- **Decision.** Domain events are keyed by aggregate id (registration id), so the events of one registration are totally ordered within a partition; there is no ordering across aggregates. CDC records are keyed by the group event id. Projections guard with `aggregate_version` so an older event never overwrites newer state even when retries or replays reorder them.
- **Failure modes.** Retry topics or application-level replay can reorder; hence the version guard.
- **Verification.** E09 (synthetic reordering 10, 12, 11, 12, 13), projection version-guard tests.

### ADR-8 Cache consistency versus availability
- **Decision.** Registration never waits for Kafka or Debezium. When the CDC pipeline is unavailable the system stays available and cache staleness is bounded by the L1 TTL (15 s) and the L2 TTL (180 s, plus or minus 20 %), with the existing anti-entropy sweep; the relay mode can be switched on (rollback). We do not silently disable all invalidation when Kafka is down: the consumer retries with backoff, and a lag/availability metric and alert fire.

### ADR-9 Connector recovery and WAL retention
- **Context.** A logical replication slot makes PostgreSQL retain WAL until the consumer confirms it. A stopped connector therefore makes WAL (and disk) grow.
- **Decision.** Dedicated slots per connector, `max_slot_wal_keep_size` set so a runaway slot cannot fill the disk (and documented: exceeding it invalidates the slot and loses the position), slot lag and retained WAL exported to Prometheus with alerts, and a runbook rule: never drop a slot as a shortcut.
- **Verification.** E08.

### ADR-10 Event schema compatibility
- **Decision.** Explicit application-level versioning: `schemaVersion` in every envelope. Consumers accept v1 and the additive v2 (unknown fields ignored); an unsupported version is a non-retryable error that goes to the dead-letter topic. No schema registry (not needed for one producer and one consumer).
- **Verification.** E13, serialization tests.

## 4. Contracts (the single source of truth for the implementation)

### 4.1 Infrastructure and naming
| Item | Value |
|---|---|
| Compose project | `outdoor-demo` (existing); event-driven services in the overlay `deploy/event-driven/docker-compose.events.yml` |
| Kafka | `apache/kafka:4.2.2`, KRaft single node (combined broker and controller), internal `kafka:9092`, host `127.0.0.1:29092`, persistent volume |
| Kafka Connect | `quay.io/debezium/connect:3.5.2.Final`, REST internal `kafka-connect:8083`, host `127.0.0.1:8183`; Prometheus JMX exporter on 9404 |
| Downstream service | new module `notification-service`, port 8087 (host `127.0.0.1:8087`), database `notification_db` on the demo PostgreSQL |
| PostgreSQL | demo `postgres` service gets `wal_level=logical`, `max_wal_senders`, `max_replication_slots`, `max_slot_wal_keep_size` through the overlay |
| CDC role | `debezium` (LOGIN REPLICATION, SELECT on the two captured tables only); password from the git-ignored `deploy/event-driven/.env.events` |
| Publications | `dbz_cache_pub` (`group_events`), `dbz_outbox_pub` (`registration_domain_outbox`); slots `dbz_cache_slot`, `dbz_outbox_slot`; created by `deploy/event-driven/postgres/init-cdc.sql`, not by Debezium |

### 4.2 Topics
| Topic | Producer | Key | Partitions | Consumers |
|---|---|---|---:|---|
| `otc.public.group_events` | Debezium connector `otc-cache-cdc` | `{"id":"<group event uuid>"}` | 3 | group `cache-invalidation` (activity-service) |
| `events.Registration` | Debezium Outbox Event Router, connector `otc-domain-outbox` | registration id | 3 | group `notification-service` |
| `otc.public.group_events.DLT`, `events.Registration.DLT` | consumers' dead-letter recoverers | original key | 1 | operators, lab replay |
| `connect-configs`, `connect-offsets`, `connect-status` | Kafka Connect | n/a | 1/3/1 | Connect |

### 4.3 CDC record handled by the cache consumer
Debezium JSON, schemas disabled. `group_events` has `REPLICA IDENTITY FULL`. The connector includes only `id, revision, status, seats_taken, capacity, updated_at` (no organizer or free text). Fields used: `op` (`c`, `u`, `d`, `r`), `before`, `after`, `source.ts_ms` (commit-time of the change in the database, used for latency), `ts_ms` (connector time).

Rules of the consumer: `c`, `r`, `u` with `after.revision > before.revision` (or no before) invalidate to `after.revision`; `u` with equal revisions is an *irrelevant change* (for example `seats_taken`) and is skipped and counted; `d` invalidates to `before.revision + 1` (a defined deletion protocol: the entry is removed and any in-flight rebuild of the old revision is rejected); a tombstone (null value) is ignored and counted; duplicates and older revisions are harmless because `rc-invalidate.lua` never lowers the fence.

### 4.4 Domain outbox table (activity_db, migration `V5__registration_domain_outbox.sql`)
`registration_domain_outbox(id uuid PK, aggregatetype text, aggregateid text, type text, payload jsonb, aggregate_version bigint, schema_version int, occurred_at timestamptz, correlation_id text, causation_id text, created_at timestamptz default now())`. The column names `id, aggregatetype, aggregateid, type, payload` are the Debezium router defaults. Retention: rows older than `activity.events.domain-outbox.retention` (default 24 h) are deleted by a scheduled cleanup; the router ignores deletes.

### 4.5 Event envelope, schema version 1 (the `payload` column and the Kafka message value)
```json
{
  "eventId": "uuid",
  "eventType": "RegistrationConfirmed | RegistrationCancelled",
  "aggregateType": "Registration",
  "aggregateId": "<registration uuid>",
  "aggregateVersion": 1,
  "occurredAt": "2026-11-30T12:00:00Z",
  "schemaVersion": 1,
  "correlationId": "uuid",
  "causationId": null,
  "payload": { "registrationId": "uuid", "groupEventId": "uuid", "participantRef": "<pseudonymous subject>", "status": "CONFIRMED" }
}
```
`aggregateVersion`: CONFIRMED is 1, CANCELLED is 2. `participantRef` is the pseudonymous identity-provider subject; no name, e-mail or token is ever included. Kafka headers carry `eventId`, `eventType`, `schemaVersion` for observability.

### 4.6 Downstream persistence (`notification_db`, Flyway)
`inbox_events(consumer text, event_id uuid, received_at, processed_at, PRIMARY KEY(consumer, event_id))`, `registration_projection(registration_id uuid PK, group_event_id, participant_ref, status, aggregate_version, updated_at)` (updated only `WHERE aggregate_version < :new`), `notification_intents(id uuid PK, source_event_id uuid UNIQUE, intent_type, recipient_ref, group_event_id, status, created_at)` (a persisted notification *intent*; nothing is ever sent).

### 4.6a Consumer transaction
```
poll record -> parse and validate (non-retryable errors go to the DLT)
BEGIN
  INSERT inbox_events ... ON CONFLICT DO NOTHING      -- 0 rows = duplicate: skip the effect
  upsert registration_projection WHERE aggregate_version < new
  INSERT notification_intents ... ON CONFLICT (source_event_id) DO NOTHING
COMMIT
acknowledge the Kafka offset (only after the commit)
```

### 4.7 Configuration names
| Property (env) | Meaning |
|---|---|
| `activity.read-cache.invalidation.mode` (`ACTIVITY_READ_CACHE_INVALIDATION_MODE`) | `OUTBOX_RELAY` (default), `CDC`, `BOTH` |
| `activity.events.domain-outbox.enabled` (`ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED`) | default `false`; the events overlay sets `true` |
| `spring.kafka.bootstrap-servers` (`SPRING_KAFKA_BOOTSTRAP_SERVERS`) | `kafka:9092` |
| `notification.consumer.mode` | `INBOX` (default); `UNSAFE_NO_INBOX` exists only for the lab baseline of E-series comparisons and only when the lab flag is on |
| `notification.perf-lab.enabled`, `activity.perf-lab.enabled` | lab-only endpoints and fault switches, key protected, never on by default |

---

# Part II. Implementation walkthrough

Everything below is read from the code on this branch (paths relative to the repository root). Excerpts are shortened but not reworded.

## 5. The whole picture

```mermaid
flowchart LR
  subgraph AS["activity-service (2 replicas)"]
    ADM["Redis Lua admission"] --> STR["Redis Streams work queue"]
    STR --> FUL["RegistrationFulfillmentService<br/>one DB transaction"]
    FUL --> GE[("group_events")]
    FUL --> RE[("registration_domain_outbox")]
    GE -. "trigger V4" .-> CO[("cache_invalidation_outbox")]
    CO --> RL["polling relay (OUTBOX_RELAY / BOTH)"]
  end
  GE -- "WAL, slot dbz_cache_slot" --> DC["Debezium otc-cache-cdc"]
  RE -- "WAL, slot dbz_outbox_slot" --> DO["Debezium otc-domain-outbox<br/>Outbox Event Router"]
  DC --> T1[["otc.public.group_events"]]
  DO --> T2[["events.Registration"]]
  T1 --> CC["CDC consumer, group cache-invalidation"]
  CC --> FENCE["Redis fence + L2, Pub/Sub"]
  RL --> FENCE
  FENCE --> L1["Caffeine L1 of every replica"]
  T2 --> NS["notification-service<br/>inbox + projection + intent, one transaction"]
  NS --> ND[("notification_db")]
  T1 -. "poison" .-> D1[["...group_events.DLT"]]
  T2 -. "poison" .-> D2[["events.Registration.DLT"]]
```

Redis admission and the Redis Streams work queue are unchanged (ADR-1). The registration transaction now writes one extra row; everything to the right of the database is asynchronous and can be down without affecting a registration (experiment E17).

## 6. Pipeline B, step 1: the transactional domain outbox

Migration `V5__registration_domain_outbox.sql` creates the table and sets `REPLICA IDENTITY FULL` on `group_events` (needed by pipeline A):

```sql
CREATE TABLE registration_domain_outbox (
    id UUID PRIMARY KEY,                  -- the stable logical event id
    aggregatetype TEXT NOT NULL,          -- 'Registration' (routes to topic events.Registration)
    aggregateid TEXT NOT NULL,            -- the registration id (Kafka message key)
    type TEXT NOT NULL,  payload JSONB NOT NULL,
    aggregate_version BIGINT NOT NULL,  schema_version INTEGER NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,  correlation_id TEXT,  causation_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_registration_domain_outbox_transition
        UNIQUE (aggregatetype, aggregateid, aggregate_version)
);
```

The unique constraint is the producer-side idempotency boundary: a transition (registration R reaches version 1 or 2) can produce at most one logical event, however often a work item is redelivered.

The write happens inside the existing seat-reservation transaction, only on the branch where the transition really happened (`RegistrationFulfillmentService.fulfill`):

```java
if (groupEventRepository.tryReserveSeat(eventId, now) == 1) {
    registration.confirm(now);
    // The domain event of this transition, committed or rolled back with it. Only this
    // branch: a rollback, a duplicate or a participant that is not admitted never gets here.
    domainOutbox.recordConfirmed(registration.getId(), eventId, participantSubject);
    return true;
}
status.setRollbackOnly();
```

`EventRegistrationService.cancel` does the same for `RegistrationCancelled` (after `tryCancelRegistration == 1` and the seat release). `DomainOutboxRecorder` builds the envelope (section 4.5), stores it, and counts the metric only in `afterCommit`, so a rolled-back transaction is never counted:

```java
RegistrationEventEnvelope envelope = new RegistrationEventEnvelope(
        UUID.randomUUID(), type.eventType(), RegistrationEventEnvelope.AGGREGATE_TYPE,
        registrationId.toString(), type.aggregateVersion(), occurredAt,
        RegistrationEventEnvelope.SCHEMA_VERSION, correlationId, null,
        new RegistrationEventEnvelope.Payload(registrationId, groupEventId, participantSubject, type.status()));
writer.insert(envelope, json);      // an insert failure is NOT swallowed: it rolls the whole transition back
countWhenCommitted(type);
```

With `activity.events.domain-outbox.enabled=false` (the default) every method returns immediately, so the feature is dark unless the events overlay turns it on.

**Why an outbox and not "publish after commit".** A direct publish has two writes to two systems that cannot commit together. Experiment E14 measures it: with every fifth publish failing, the direct baseline committed 60 registrations and delivered 48 (12 silently missing); the outbox variant committed 60 and delivered 60.

## 7. Debezium and the Outbox Event Router

`deploy/event-driven/connectors/otc-domain-outbox.json` (password omitted) reads only the outbox publication and turns an inserted row into a Kafka record:

```json
"slot.name": "dbz_outbox_slot", "publication.name": "dbz_outbox_pub", "publication.autocreate.mode": "disabled",
"table.include.list": "public.registration_domain_outbox",
"skipped.operations": "t,u,d",
"heartbeat.action.query": "SELECT pg_logical_emit_message(false, 'dbz-heartbeat', now()::text)",
"message.prefix.exclude.list": ".*",
"transforms": "outbox",
"transforms.outbox.type": "io.debezium.transforms.outbox.EventRouter",
"transforms.outbox.route.by.field": "aggregatetype",
"transforms.outbox.route.topic.replacement": "events.${routedByValue}",
"transforms.outbox.table.expand.json.payload": "true",
"transforms.outbox.table.field.event.key": "aggregateid",
"key.converter": "org.apache.kafka.connect.storage.StringConverter"
```

Decisions that came from observing the real stack, not from documentation:

- **Publications and slots are created by `deploy/event-driven/postgres/init-cdc.sql`**, not by Debezium (`publication.autocreate.mode=disabled`), so the connector's role needs no ownership. `dbz_outbox_pub` publishes INSERT only: the retention cleanup deletes never reach Debezium.
- **Heartbeat needs an action query.** `heartbeat.interval.ms` alone did not advance the slot while other tables wrote WAL; `pg_logical_emit_message` writes one tiny WAL message every 10 s and brings the slot lag from megabytes to hundreds of bytes.
- **`message.prefix.exclude.list=.*`.** Logical decoding messages are routed to a topic by Debezium; with auto topic creation off, the first heartbeat blocked the connector's producer until this was set.
- **Column list.** A publication column list is impossible with `REPLICA IDENTITY FULL`, so the cache connector drops `organizer_subject`, `trail_id`, `title`, `description` client-side with `column.include.list`; they cross the Docker network to Connect but never reach Kafka.
- The router puts the registration id in the message key (so one registration is ordered within a partition, ADR-7) and expands `payload` into the value; `eventId`, `eventType`, `schemaVersion` travel as headers.

## 8. Pipeline A: CDC cache invalidation

```mermaid
sequenceDiagram
  autonumber
  participant W as Writer (admin update)
  participant PG as PostgreSQL group_events
  participant DBZ as Debezium otc-cache-cdc
  participant K as Kafka otc.public.group_events
  participant C as CDC consumer (one replica)
  participant R as Redis (fence, L2, Pub/Sub)
  participant L1 as Caffeine L1 (every replica)
  W->>PG: UPDATE title (BEFORE trigger: revision 1 to 2)
  PG-->>DBZ: WAL change, REPLICA IDENTITY FULL (old row)
  DBZ->>K: record op=u, before.revision 1, after.revision 2
  K->>C: poll
  C->>C: parse, revision moved, so invalidate to 2
  C->>L1: invalidate local entry
  C->>R: rc-invalidate.lua: raise fence to 2, delete L2 entry
  C->>R: publish revision 2 with source commit time
  R-->>L1: every other replica clears its Caffeine
  C->>K: ack offset (only after the effects)
```

The consumer applies one record (`CdcCacheInvalidationConsumer.apply`):

```java
OptionalLong revision = change.invalidationRevision();
if (revision.isEmpty()) { metrics.record(op, "irrelevant"); return; }   // seats_taken changed, revision did not
long target = revision.getAsLong();
l1.invalidate(change.id(), target);
String code = l2.invalidate(change.id(), target);        // rc-invalidate.lua: monotonic, never lowers the fence
l2.publish(change.id(), target, change.sourceTsMs() != null ? change.sourceTsMs() : fenceAtMs);
```

Rules of the parser/consumer (section 4.3) and why they are safe:

| Record | Action | Why safe |
|---|---|---|
| `c`, `r`, or `u` with a higher revision | invalidate to `after.revision` | the fence only moves up |
| `u` with an equal revision (`seats_taken`) | skipped and counted `irrelevant` | does not change cacheable data |
| `d` | invalidate to `before.revision + 1` | removes the entry and rejects an in-flight rebuild of the old revision |
| tombstone (null value) | ignored and counted | Debezium emits it after a delete |
| duplicate or older revision | `NOOP` (but the publish is repeated) | the Lua script never lowers a fence, so replay is harmless |

Error handling (`CdcConsumerConfiguration`): manual `MANUAL_IMMEDIATE` ack after the effect; a record that cannot be parsed is not retried and goes to `otc.public.group_events.DLT` (offset committed only after the DLT publish succeeded, `setFailIfSendResultIsError(true)`); Redis being unavailable is retried forever with capped exponential backoff (the partition stalls by design, ADR-8); other failures get five bounded retries and then the DLT.

**Modes.** `activity.read-cache.invalidation.mode` is `OUTBOX_RELAY` (default, the polling relay of the cache work), `CDC`, or `BOTH`. In `CDC` mode the relay's `poll()` returns at once but still trims `cache_invalidation_outbox` once a minute (rows older than the retention, in batches of 1000 with `SKIP LOCKED`), because nothing marks rows published any more:

```java
if (!properties.invalidation().mode().relayEnabled()) {
    trimUnconsumedOutbox();   // CDC mode: Debezium delivers the change; only keep the table from growing
    return;
}
```

Anti-entropy (`L1Reconciler`, 3 s) and the L1 TTL (15 s) stay active in every mode as the final bound.

## 9. Pipeline B, step 2: the idempotent consumer

`notification-service` (port 8087, `notification_db`) consumes `events.Registration`. One Kafka record is handled in one database transaction (`InboxEventProcessor`):

```java
int inserted = jdbc.update(INSERT_INBOX, CONSUMER, event.eventId());   // ON CONFLICT (consumer, event_id) DO NOTHING
if (inserted == 0) { return ProcessingResult.duplicateEvent(); }
int projectionRows = jdbc.update(UPSERT_PROJECTION, ...);              // ... WHERE registration_projection.aggregate_version < EXCLUDED.aggregate_version
int intentRows = projectionRows == 1 ? jdbc.update(INSERT_INTENT, ...) : 0;   // source_event_id UNIQUE
faults.beforeCommit();                                                 // lab crash point: statements ran, nothing committed
jdbc.update(MARK_PROCESSED, CONSUMER, event.eventId());
```

The offset is acknowledged by the listener only after `process` returned, that is after the commit (`MANUAL_IMMEDIATE`, so the offset is committed synchronously at `acknowledge()`).

```mermaid
sequenceDiagram
  autonumber
  participant K as Kafka events.Registration
  participant N as notification-service
  participant DB as notification_db
  K->>N: record (event id E)
  N->>DB: BEGIN
  N->>DB: INSERT inbox (consumer, E) ON CONFLICT DO NOTHING
  alt 1 row inserted
    N->>DB: upsert projection WHERE version is older
    N->>DB: INSERT notification intent (source_event_id E)
    N->>DB: COMMIT
    Note over N: crash here (E06): the effect is committed, the ack is not
    N->>K: ack offset
  else 0 rows (duplicate)
    N->>DB: COMMIT (nothing changed)
    N->>K: ack offset, count a duplicate
  end
```

Why the two crash points are both safe: a crash before the commit (E05) rolls everything back and Kafka redelivers, so the event is applied once; a crash after the commit but before the ack (E06) leads to a redelivery that hits the inbox primary key and is counted as a duplicate, with no second effect. Correctness rests on the primary key, not on any lock, cache or in-memory set (ADR-5): E04 shows 810 duplicate deliveries producing exactly one effect each, and the module's tests run 50 concurrent deliveries of one event id from 50 threads into one inbox row.

Failure classification (`FailureClassifier`, section "notification-service" of the module): database unreachable is retried forever with capped backoff and never dead-lettered; transient and unexpected errors get `max-retries` (6) in place (seek back, so order is preserved) and then the dead-letter topic; `InvalidEventException` and `UnsupportedSchemaException` (a version this consumer does not know) go to the DLT at once with key, bytes and headers kept (E12, E13).

## 10. Observability and the lab

- **Metrics.** Domain outbox (`otc.events.outbox.*`), CDC consumer (`otc.cdc.*`), notification consumer (`otc.consumer.*`), plus PostgreSQL slot gauges (`pg_cdc_slot_*`) and Debezium/Connect JMX series, scraped by the existing Prometheus.
- **Dashboards 07 to 10** (`deploy/perf-lab/grafana/event_dashboards.py`): Kafka pipeline, Debezium and WAL, outbox and inbox reliability, CDC cache consistency. Screenshots of real windows are in `docs/images/perf-lab/grafana-events-*.png` and are described in `docs/performance-lab/DASHBOARDS.md`.
- **Alerts** (`deploy/event-driven/prometheus/alerts.yml`, nine lab-default rules): connector down, sustained consumer lag, processing failures, dead letters, CDC consumer not running, slot lag, retained WAL, and CDC latency. They are laptop defaults, not production SLOs. No rule covers "connector RUNNING but slot inactive" (section 13).
- **Lab.** The Performance Lab orchestrator (`perf-lab/server`) runs E01 to E18. Before each experiment it checks that the pipeline is really streaming (connector RUNNING and slot active and consumer group has members), and every result records the host load, because the Docker VM stalls under host load. Fault injection is allowlisted: stop, pause, kill of `kafka-connect` and `notification-service`, and lab endpoints behind a key; nothing is injected outside an experiment.

---

# Part III. Results

All runs are in `perf-lab/recorded/<run id>/result.json` (run ids are `YYYYMMDD-HHMMSS-eNN-xxxx`). The matrix lists the final-code run(s); earlier BLOCKED, FAIL and INCONCLUSIVE runs are kept in the same folder and explained in `docs/performance-lab/EVENTS_EXPERIMENTS_NOTES.md`. Host: Apple M4, Docker 7 GiB, one machine; load at start 2.2 to 5.5 unless stated.

| Exp | Question | Run | Verdict | Measured |
|---|---|---|---|---|
| E01 | Does a committed change reach Kafka and the fence? | `114010-e01-62fc` (3 runs) | PASS | 5 changes: end-to-end p50 178 ms, max 214 ms |
| E02 | Does a rolled-back transaction publish anything? | `114042-e02-ece0` | PASS | inside the transaction the outbox held 1 row; after the rollback 0 rows, 0 Kafka records, 0 intents, 0 projections for it (20 s window); a control change committed afterwards was captured and advanced the fence in 65 ms, so the pipeline was alive |
| E03 | Is outbox delivery atomic with the registration? | `114118-e03-d46e` | PASS | 20 confirmed = 20 outbox = 20 Kafka = 20 inbox = 20 intents |
| E04 | Does duplicate delivery produce one effect? | `114134-e04-8885` | PASS | 10, 100, 500 copies of one event: inbox 1 each; burst 20 x 200 copies: inbox 20; 810 duplicates absorbed |
| E05 | Crash before commit | `120912-e05-a044` | PASS | exit 137; nothing visible while down; after restart 1 inbox row, processed 1 / duplicate 0; crash-to-effect 9.3 s |
| E06 | Crash after commit, before ack | `120935-e06-4b61` | PASS | effect already committed while down; after restart processed 0 / duplicate 1; redelivery 8.4 s |
| E07 | Consumer outage and backlog drain | `131255-e07-837a` | PASS | 200 events (20 real, 180 synthetic): peak lag 200, drained in 0.8 s (254 events/s), lag 0 |
| E08 | Debezium outage and WAL recovery | `121834-e08-8f55` (pause 61 s), `122025-e08-6eb4` (Connect stopped 62 s) | PASS, PASS | during: inbox 0, fence unchanged, retained WAL peak 799 KiB / 1188 KiB (cap 2 GiB); alert KafkaConnectorDown fired and resolved; after: 51/51 events, every revision present, WAL released |
| E09 | Stale and out-of-order invalidation | `114152-e09-960b` | PASS | records 10, 12, 11, 12, 13: fence 10, 12, 12, 12, 13; outcomes applied/applied/noop/noop/applied; 4 stale rebuilds rejected |
| E10 | CDC versus a stale rebuild (version-fencing race) | `114206-e10-8146`, `114216-e10-c346` | PASS, PASS | commit-to-fence 135 ms and 47 ms; stale population rejected; revision 1 never visible in the cache |
| E11 | Cross-instance invalidation | `114225-e11-8821` (3 runs) | PASS | L1 propagation p50 159 ms, max 355 ms; a deliberately dropped Pub/Sub message healed by anti-entropy after 1792 ms |
| E12 | Retry and dead-letter | `120650-e12-6869` | PASS | 3 transient failures: one effect; bound 6 then DLT; permanent and poison: DLT; replay: HTTP 200, then duplicate, still one effect |
| E13 | Schema compatibility | `120631-e13-7946` | PASS | v1 and additive v2 applied (5 + 5); v99 and missing field dead-lettered (5 + 5) |
| E14 | Outbox versus dual write | `120741-e14-c601` | PASS | direct baseline (UNSAFE, lab only): committed 60, delivered 48, 12 missing; outbox: 60 and 60 |
| E15 | Polling relay versus CDC latency | `20261201-232055-e15-6eb3` (final), `152948-e15-e0bc` | INCONCLUSIVE, INCONCLUSIVE | commit-to-fence p50 110 vs 115 ms, CDC minus relay +4.8 ms, 95 % CI -2.2..17.3 (earlier run +12 ms, CI 0..22.5): not resolved. Polling scans of the outbox table fell from 11.75/s to 0.1/s |
| E16 | Sustained throughput | `231120-e16-0c50` (final), `151601-e16-7bb6`, `152030-e16-302b` | PASS | 5, 10, 20 per second, 2 trials: registration end-to-end p50 112 to 121 ms, p95 175 to 193 ms, consumer lag 0, produced = confirmed = inbox |
| E17 | Registration correctness during an outage | `121101-e17-17b4` (both), `130535-e17-fee1` (Connect), `130734-e17-616b` (consumer) | PASS x3 | 20/20 confirmed during the outage; capacity 10 with 15 users: 10 confirmed, 5 rejected; 30 outbox rows during the outage, inbox 30/30 after recovery; catch-up 18 s, 85 s, 130 s |
| E18 | Cost of triggers, outbox row and `REPLICA IDENTITY FULL` | `230932-e18-3bee` (final), `143141-e18-f0f3` | PASS | 1 change record per registration, all dropped as irrelevant; WAL per registration transaction 1624 B bare, +1008 B outbox row, +0 triggers, +168 B FULL; outbox insert +0.18 ms (CI 0.17..0.20) |

How to read E15 honestly: the two latency distributions overlap, the per-pair differences change sign, and the confidence interval contains zero in the final run. The experiment therefore supports no claim that CDC is faster or slower. What it does show is a difference in work: the relay's polling cost about 11.75 scans of `cache_invalidation_outbox` per second against 0.1 per second for CDC (the 60 s trim only), at a cost of running Kafka, Connect and a replication slot.

Throughput numbers are measurements of this laptop at the rates tested; E16 found no saturation up to 20 per second and does not state a maximum.

---

# Part IV. Limitations and known issues

These are documented, not hidden.

1. **M3, pseudonymous subject in more places than intended.** `participantRef` is the identity provider's `sub`, a pseudonymous id. It now appears in the domain outbox row and payload, in Kafka, in `notification_db` (`registration_projection`, `notification_intents`) and in dead-letter records. No name, e-mail or token is stored, but the pseudonymous id lives in four more places. Retention: the outbox 24 h, the inbox 7 d, Kafka topics by their retention; the projection and intents have no deletion path yet. The lab's read-only role is granted columns that exclude `participant_ref` and `recipient_ref`.
2. **M4, V5 alters a hot table without a lock timeout.** `ALTER TABLE group_events REPLICA IDENTITY FULL` takes an `ACCESS EXCLUSIVE` lock. V5 is already applied, so it must not be edited (Flyway checksum); a future migration of a busy table should set `lock_timeout`. The lock was short on the lab database; this was not measured under load.
3. **WAL retention is a trade.** A stopped connector makes PostgreSQL keep WAL for its slot. `max_slot_wal_keep_size=2GB` is a safety net: beyond it the slot is invalidated and the position is lost (a new snapshot would be needed). Outages in E08 produced under 1.2 MiB. Never drop a slot as a shortcut.
4. **A running connector is not a streaming connector.** During a Connect rebalance under CPU starvation both connectors reported RUNNING while both slots were inactive (section "Case 7" of the case studies). The lab preflight now checks the slot; no alert rule does (the nine rules cover connector state, lag and WAL, not slot activity). A rule on `pg_cdc_slot_active == 0` is the obvious follow-up.
5. **After a Connect restart the slot flushes at the next change.** Debezium prints "LSN flushing is not allowed yet" until a real change event arrives, so retained WAL can stay a few MB on an idle database until then.
6. **Slot lag of the outbox slot drifts** with the instance's other WAL when no outbox row is written (110 KB to 1.2 MB after 160 metadata updates in E16), because only a change to the captured table advances the flush. Observed, not attributed beyond that; the slot-lag alert threshold (32 MiB) is far above it.
7. **Every seat change produces one CDC record that is then dropped.** `REPLICA IDENTITY FULL` and capturing `group_events` mean each registration yields one change record the cache consumer discards as irrelevant (E18). At 20 registrations per second that was 20 records per second with no measurable effect (E16). A Debezium filter on unchanged revisions would be the first optimisation if volumes grew; none was made because no evidence justified it.
8. **Delivery is at-least-once; effects are effectively once.** There is no global exactly-once claim. Ordering is per registration (partition key), not global; the projection is guarded by `aggregate_version`.
9. **Single-node lab.** One Kafka broker with replication factor 1, one Connect worker, one notification-service replica at concurrency 1, no schema registry, no TLS or authentication inside the Docker network. Multi-replica or higher-concurrency consumption of `events.Registration` was not tested. A Kafka broker outage was not tested (E17 covers Connect and the consumer).
10. **Clocks.** Debezium `source.ts_ms` is the database host's wall clock; the application clock may differ. The lab measures the offset (about 0 to 2 ms on a calm host) and reports negative intervals as skew, not as zero.
11. **Load sensitivity.** On this laptop the Docker VM stalls when the host is busy: a Kafka CLI call took up to 154 s, restart times were 5 to 188 s depending on load, and PostgreSQL crash recovery (exit code 2, replication slots intact, no data lost) happened twice under external load of 15 to 75 that was not caused by the lab. All recovery times in Part III are reported with their load.
12. **Experiment limits.** E05/E06 crash with `Runtime.halt(137)` (a real exit 137 and a Docker restart), not a power loss; E07 uses real outbox events only for the first 20 of 200; E15 does not measure recovery behaviour of the two modes; E16 stopped a 30/40 per second probe at the wrap-up (not a valid 40/s result); E18's WAL per registration of 19 to 32 KB in the live part is an instance-wide upper bound, and its latency differences between mechanisms are small (0.1 to 0.2 ms) and not consistent in sign across rounds for the triggers and `FULL` steps.
13. **Lab text wording.** A few scenario-written strings print `null` for a value that was not read (for example E09 trace notes "L1 revision null" for an empty L1). Cosmetic.
14. **The lab-only baseline.** `notification.consumer.mode=UNSAFE_NO_INBOX` and the direct-publish endpoint exist only for E04 and E14 comparisons, require the lab flag, and are labelled UNSAFE in every result.

---

# Part V. Reproduction

```bash
scripts/demo-up.sh                       # Local Demo (first time only)
scripts/perf-lab-up.sh --instances 2     # Prometheus, Grafana, two activity-service replicas
ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC scripts/events-up.sh    # Kafka, Connect, connectors, notification-service
scripts/events-verify.sh                 # expect: ALL CHECKS PASSED
node perf-lab/server/cli.js events [--only E01,E04] [--repeat 3]  # the experiments (waits for host load < 8)
node perf-lab/server/cli.js run E15 '{}' # one experiment, about 10 minutes
```

After the first events start the demo postgres runs with `wal_level=logical` and holds two replication slots, so on later days start the stack through `scripts/events-up.sh` and the overlay compose files (see the runbook), not `scripts/demo-up.sh` alone. Details, failure handling and recovery steps: `docs/EVENT_DRIVEN_RUNBOOK.md`. A five to eight minute walkthrough: `docs/EVENT_DRIVEN_DEMO_GUIDE.md`. Case studies: `docs/EVENT_DRIVEN_ENGINEERING_CASE_STUDIES.md`.

---

# Appendices (configuration and observed facts)

## Appendix A. activity-service: configuration and behaviour

| Environment variable | Property | Default | Notes |
|---|---|---|---|
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED` | `activity.events.domain-outbox.enabled` | `false` | the events overlay sets `true` |
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_RETENTION` | `...retention` | `24h` | rows older are deleted |
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_CLEANUP_INTERVAL` / `_BATCH` | `...cleanup-interval`, `...cleanup-batch` | `60s`, `500` | rows per DELETE, at most 20 batches per run |
| `ACTIVITY_EVENTS_DOMAIN_OUTBOX_STATS_INTERVAL` | `...stats-interval` | `15s` | refresh of the `rows` and `oldest.age` gauges |
| `ACTIVITY_READ_CACHE_INVALIDATION_MODE` | `activity.read-cache.invalidation.mode` | `OUTBOX_RELAY` | `OUTBOX_RELAY`, `CDC`, `BOTH` |
| `SPRING_KAFKA_BOOTSTRAP_SERVERS` | `spring.kafka.bootstrap-servers` | `localhost:9092` | needed only in CDC or BOTH mode or for the lab endpoints |
| `ACTIVITY_READ_CACHE_CDC_TOPIC`, `_GROUP_ID`, `_DLT_TOPIC` | `...invalidation.cdc.*` | `otc.public.group_events`, `cache-invalidation`, `...DLT` | the DLT has 1 partition (the send lets Kafka choose) |
| `ACTIVITY_READ_CACHE_CDC_AUTO_OFFSET_RESET`, `_MAX_POLL_RECORDS` | | `earliest`, `50` | a brand new group replays the retained topic once; every replayed record is idempotent |
| `ACTIVITY_READ_CACHE_CDC_RETRY_*`, `_REDIS_OUTAGE_*`, `_DLT_RETRY_PAUSE` | | `200ms` x2.0 up to `5s`, 5 attempts; Redis outage `500ms` x2.0 up to `10s`, never gives up; DLT retry pause `1s` | |

Behaviour to know:

- Default configuration creates no Kafka client and no CDC bean; the relay polls exactly as before.
- The CDC topic is produced with schemas disabled (bare Debezium envelope; a `{"schema","payload"}` wrapper is tolerated). The connector includes `id, revision, status, seats_taken, capacity, updated_at`; the table has `REPLICA IDENTITY FULL` (V5) so an `u` record carries `before.revision`.
- Consumer order per record: local L1, then the Redis fence and entry (`rc-invalidate.lua`), then the Pub/Sub publish. The publish is repeated even for a Lua `NOOP` so a retry after a failed publish still reaches the other replicas. The commit time (`source.ts_ms`) travels in the Pub/Sub message so each replica measures commit to its own L1.
- Offsets: manual ack after the effect. Redis unavailable: retried forever with capped backoff, the partition stalls by design. Invalid record: straight to the DLT, offset committed only after the DLT publish succeeded; if the publish fails the record is redelivered after the pause.
- Domain outbox is written only when `tryReserveSeat == 1` (confirm) or `tryCancelRegistration == 1` with the seat released (cancel). A unique violation on `(aggregatetype, aggregateid, aggregate_version)` is not swallowed: it rolls the transition back. `cancel` takes the registration row with `SELECT ... FOR UPDATE` first (only when the flag is on).
- The `cdcInvalidation` health indicator is always `UP` (information); the numbers are the `otc.cdc.*` meters. Kafka client metrics (`kafka_consumer_*`) are bound by Spring Boot.
- Lab endpoints (only with `activity.perf-lab.enabled=true`, header `X-Perf-Lab-Key`): `GET /internal/perf-lab/events/cdc/state`, `POST .../dual-write`, `POST .../outbox-variant`, `/clock`, `/touch/{id}`, `/rollback-tx`, and `/e18/*` (a scratch schema `perflab_e18` that copies the live trigger definitions; production tables, triggers and REPLICA IDENTITY are never altered, checked before and after every run).

Metrics: `otc.events.outbox.{committed,insert.failures,rows,oldest.age.seconds,cleanup.deleted}`; `otc.cdc.{records,latency.commit_to_received,latency.commit_to_fence,processing.duration,failures,retries,dlt,consumer.running}`; `otc.cache.invalidation.processed{source="cdc"}`.

## Appendix B. notification-service: configuration and decisions

Port 8087, database `notification_db` (Flyway), image `outdoor/notification-service:local`, non-root. Readiness depends on the database only (Kafka down does not make it unready). Properties: `notification.kafka.topic=events.Registration`, `.group-id=notification-service`, `.topic-partitions=3`, `.dlt-partitions=1`; `notification.consumer.mode=INBOX` (`UNSAFE_NO_INBOX` refused unless the lab flag is on), `.concurrency=1`; `notification.retry.initial-interval=200ms`, `.multiplier=2.0`, `.max-interval=10s`, `.max-retries=6`, `.permanent-error-retries=0`; `notification.inbox.retention=7d`; `spring.kafka.consumer.enable-auto-commit=false`, `max-poll-records=50`, `session.timeout.ms=10000`.

Decisions that deviate from, or refine, the original brief:

1. **`MANUAL_IMMEDIATE` ack, not `MANUAL`.** With `MANUAL` the offset commit is deferred to the end of the poll batch; `MANUAL_IMMEDIATE` commits synchronously at `acknowledge()`, exactly after the database commit. Same contract, smaller redelivery window.
2. **Retry classification** (`FailureClassifier`): database unreachable is retried forever with capped backoff and never dead-lettered; deadlock, serialization, injected transient and unexpected errors get `max-retries` then the DLT; `PermanentBusinessException` goes to the DLT at the first failure; `InvalidEventException` and `UnsupportedSchemaException` are non-retryable. Retries are in place with a seek back (no retry topics), which preserves partition order. Dead-lettered offsets are committed once the DLT publication is confirmed.
3. **DLT** has one partition, so the partition is left to the key partitioner; key, value bytes and headers are kept (byte-faithful even for non-UTF-8 poison).
4. **Topic creation is asynchronous** (`TopicProvisioner`), because Spring's `KafkaAdmin` blocked start-up for about 20 s when Kafka was unreachable; the consumer has `allow.auto.create.topics=false`, so a missing topic never becomes a one-partition topic by accident.
5. A stale event (older `aggregate_version`) creates no intent (the review fixed the earlier unconditional behaviour); only a state change creates one.
6. Parser strictness beyond the contract: `payload.status` must match `eventType`, `aggregateId` must equal `payload.registrationId`; envelope JSON is parsed as a tree so unknown fields are ignored on v1 and v2. A missing `causationId` is simply absent from the value (the router drops nulls).
7. `session.timeout.ms=10000` (the Kafka default is 45 s): after `halt(137)` the dead member stays in the group until the session expires, which delays redelivery; 10 s keeps experiments short.

Metrics: `otc.consumer.events{outcome=processed|duplicate|failed|dlt|invalid}`, `otc.consumer.processing.duration`, `otc.consumer.effects.committed{effect}`, `otc.consumer.inbox.rows`, `otc.consumer.retries`, `otc.consumer.rebalances{event}`, `otc.consumer.lag.commit_to_effect` (business commit minus the producer's `occurredAt`, a lower bound that is sensitive to clock skew). Lab endpoints under `/internal/perf-lab/events` (404 with no key, 403 with a wrong key): `state`, `faults`, `pause`, `resume`, `strategy`, `publish`, `publish-sequence`, `publish-poison`, `replay` (only records that carry `x-lab-synthetic: true`), `participation`, `reset`.

## Appendix C. Infrastructure facts observed on the running stack

- **Versions.** Kafka `apache/kafka:4.2.2` (KRaft, one node, heap 256-384 MB, limit 768 MB); `quay.io/debezium/connect:3.5.2.Final` (heap 256-512 MB, limit 1 GB); Prometheus JMX exporter agent 1.0.1 (checksum verified, fetched by `events-up.sh`, git-ignored); kafka-exporter v1.9.0; PostgreSQL `postgis/postgis:17-3.5` with `wal_level=logical`, `max_wal_senders=10`, `max_replication_slots=10`, `max_slot_wal_keep_size=2GB`.
- **Overlay.** `deploy/event-driven/docker-compose.events.yml` changes only command arguments of postgres (data volume kept) and environment of the activity replicas (`ACTIVITY_EVENTS_DOMAIN_OUTBOX_ENABLED`, `SPRING_KAFKA_BOOTSTRAP_SERVERS`, `ACTIVITY_READ_CACHE_INVALIDATION_MODE`); `events-up.sh` recreates the replicas only when the configuration differs.
- **Outbox connector needs Flyway V5**; `events-up.sh` skips it with a message until the table exists and registers it on the next run.
- **Router verified on real messages** against a scratch database (scratch connector, slot and database deleted afterwards): key is the aggregate id as a plain string, value the expanded envelope, headers `eventId`, `eventType`, `schemaVersion`, `aggregateVersion`, `occurredAt`, `correlationId`; updates are ignored with a warning, deletes produce nothing.
- **`dbz_outbox_pub` publishes INSERT only; `dbz_cache_pub` publishes insert, update and delete (no TRUNCATE).** The Debezium role has `SELECT` on the two captured tables only (column-level on the outbox), and the lab's read-only role has column-level `SELECT` on `notification_db` without `participant_ref` and `recipient_ref`.
- **Tools are slow on a busy host.** `kafka-console-consumer`, `kafka-topics` and `kafka-consumer-groups` run a JVM inside the broker container: 7 to 45 s per call at load 15, up to 154 s once. `events-verify.sh` therefore uses few JVM runs and takes 1 to 2.5 minutes under load.
- **Prometheus config is a single-file bind mount**; after a host edit `SIGHUP` fails ("no such file") and `docker compose restart prometheus` fixes it. `postgres-exporter` reads `queries.yaml` only at start.
- **Debezium smoke latency** (`ts_ms - source.ts_ms`): 24 to 449 ms, typically 40 to 90 ms under load; 2 to 295 ms in the last `events-verify.sh` of 2026-12-02.

# Progress log

(Updated after each milestone; see the final report for results.)

- 2026-11-30: branch created from `main` `9d4b42c`; images chosen (Kafka 4.2.2, Debezium 3.5.2.Final); Part I written.
- 2026-12-01: milestones 1 to 4 done and verified. Infra (Kafka 4.2.2 KRaft, Connect/Debezium 3.5.2.Final, slots, publications, exporters) up; `events-verify.sh` 20/20. Domain outbox + CDC consumer (activity-service, 466 tests) and `notification-service` (63 tests) built; real chain proven (20 registrations: 20 outbox rows, Kafka offsets 20, inbox 20, intents 20). Independent review: no HIGH; ten findings fixed (M1 timeouts as infrastructure, M2 no intent for stale events, M5 column-level Debezium grant, topic compaction, create-topics default off, batched trim, and others); M3 (pseudonymous subject in more places) and M4 (V5 ALTER without lock timeout; V5 is applied so it must not be edited) documented as limitations.
- 2026-12-01: incident observed (not planned): Kafka CPU saturation made the Connect worker lose its coordinator and rebalance; both connectors then reported RUNNING while both replication slots were INACTIVE (WAL retained). Recovered by restarting the kafka-connect container (no slot dropped, no snapshot). The lab preflight now checks that slots are really active.
- 2026-12-01: lab batch 1 (E01, E02, E03, E04, E09, E10, E11) PASS on the final code (12 runs, load 4-6); earlier BLOCKED/FAIL/INCONCLUSIVE runs kept with root causes (harness brittleness under load; E10 failures were the pipeline not streaming). Batch 2 (E05-E08, E12-E14, E17) running.
- 2026-12-01: batch 2 (E05, E06, E07, E08, E12, E13, E14, E17) PASS on the final code; two PostgreSQL crash-recoveries (exit code 2, slots intact) were observed under external host load and recorded as infrastructure events. Batch 3 on that day: E18 PASS, E16 PASS, E15 INCONCLUSIVE, but recorded before the `flattenMetrics` change.
- 2026-12-02: after a laptop restart the stack was restored (full overlay compose, not `demo-up.sh`: see the runbook), `events-verify.sh` ALL CHECKS PASSED, and E15, E16 and E18 were re-run on the final lab code on a calm host (E18 PASS `230932-e18-3bee`, E16 PASS `231120-e16-0c50`, E15 INCONCLUSIVE `232055-e15-6eb3`). Dashboards 07 to 10 were screenshotted over real run windows; panels that showed No data for a counter that does not exist yet now show a measured zero, alert panels and empty-by-design panels say so. The Lab UI was verified on real recorded runs. Documentation completed (Parts II to V, appendices, case studies, runbook, demo guide, learning guide module 11).
- 2026-12-02: full regression: backend 8 modules 844 tests, 0 failures (activity-service 480, notification-service 63); frontend build, lint and 400 tests; `perf-lab` 95 tests. Secret scan of 571 changed files: no secret value. Not merged, not pushed.
