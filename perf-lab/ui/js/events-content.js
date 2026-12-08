/* Static design knowledge of the event-driven architecture (docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md Part I).
 * Everything here is DOCUMENTATION of the design, written from the repository sources. It is never measured data:
 * measured numbers come only from a run's result.json (events object) or from GET /api/events/live. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});

  var A = "Project/Backend/activity-service/src/main/";
  var AT = "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/";
  var N = "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/";
  var D = "deploy/event-driven/";

  /* Layout: columns of 154 px, boxes 120 px wide. */
  function cx(c) { return 20 + c * 154; }
  var ROW = { a1: 72, a2: 205, b1: 378, b2: 515 };

  /* live: keys looked up in GET /api/events/live; hl: values of events.architectureHighlight that light the node. */
  var NODES = [
    { id: "pg_ge", lane: "A", c: 0, r: "a1", t: "PostgreSQL", s: ["group_events", "revision trigger"], kind: "store", hl: ["postgres"], live: ["postgres"],
      what: "Source of truth for Group Events. Every committed change of a cacheable column bumps group_events.revision (trigger) and, in the same transaction, writes cache_invalidation_outbox for the polling relay.",
      config: [["Database", "activity_db"], ["Captured table", "public.group_events (REPLICA IDENTITY FULL)"], ["wal_level", "logical (events overlay)"], ["max_slot_wal_keep_size", "2GB safety net"]],
      files: [A + "resources/db/migration/V1__create_group_events.sql", A + "resources/db/migration/V4__event_revision_and_cache_outbox.sql", D + "postgres/init-cdc.sql"],
      inv: ["revision never decreases", "seats_taken between 0 and capacity (CHECK)"],
      fail: "PostgreSQL down: registrations cannot be fulfilled; Redis admission still answers, queued entries wait in the stream.", exp: ["E01", "E08"] },
    { id: "wal", lane: "A", c: 1, r: "a1", t: "WAL + slot", s: ["dbz_cache_slot", "pub dbz_cache_pub"], kind: "store", hl: ["wal"], live: ["wal", "slot", "cache-slot"],
      what: "The write-ahead log decoded by pgoutput. A dedicated logical replication slot makes PostgreSQL keep WAL until the connector confirms it.",
      config: [["Slot", "dbz_cache_slot (not dropped on stop)"], ["Publication", "dbz_cache_pub: INSERT, UPDATE, DELETE of group_events"], ["Created by", "init-cdc.sql, never by Debezium"]],
      files: [D + "postgres/init-cdc.sql", D + "connectors/otc-cache-cdc.json"],
      inv: ["a stopped connector never loses its position while the slot exists", "retained WAL is bounded by max_slot_wal_keep_size"],
      fail: "Connector stopped: WAL accumulates behind the slot. Beyond max_slot_wal_keep_size the slot is invalidated and its position is lost (a re-snapshot is needed). Never drop a slot as a shortcut.", exp: ["E08"] },
    { id: "dbz_cache", lane: "A", c: 2, r: "a1", t: "Debezium", s: ["connector", "otc-cache-cdc"], kind: "connector", hl: ["debezium"], live: ["otc-cache-cdc", "debezium", "connector"],
      what: "Reads the slot and writes one JSON change record per row change to Kafka. Only id, revision, status, seats_taken, capacity, updated_at leave the connector.",
      config: [["Image", "quay.io/debezium/connect:3.5.2.Final"], ["Plugin", "pgoutput, snapshot.mode initial"], ["Heartbeat", "10 s with pg_logical_emit_message action query"], ["Errors", "errors.max.retries -1, restart wait 10 s"]],
      files: [D + "connectors/otc-cache-cdc.json", D + "connect/register-connectors.sh"],
      inv: ["column.include.list keeps organizer and free text out of Kafka"],
      fail: "Connector or Connect worker down: invalidation stops, cache staleness falls back to the L1 TTL and the anti-entropy sweep; OUTBOX_RELAY mode is unaffected.", exp: ["E01", "E08", "E09"] },
    { id: "topic_cdc", lane: "A", c: 3, r: "a1", t: "Kafka topic", s: ["otc.public.", "group_events"], kind: "topic", hl: ["kafka"], live: ["topic-cdc", "kafka"],
      what: "Ordered change stream of group_events, keyed by group event id so one event's changes stay in one partition.",
      config: [["Partitions", "3"], ["Key", "{\"id\": \"<group event uuid>\"}"], ["Broker", "apache/kafka:4.2.2, KRaft, one node"]],
      files: [D + "kafka/create-topics.sh", D + "docker-compose.events.yml"],
      inv: ["per-key order inside a partition"], fail: "Broker down: the connector retries; WAL accumulates in the slot until Kafka returns.", exp: ["E08", "E10"] },
    { id: "cg_cache", lane: "A", c: 4, r: "a1", t: "CDC consumer", s: ["group cache-", "invalidation"], kind: "consumer", hl: ["consumer"], live: ["cache-invalidation", "cdc-consumer", "consumer"],
      what: "One shared consumer group: each record is processed once by one replica, which advances the Redis fence, removes the L2 entry and publishes the invalidation so every replica clears its own L1.",
      config: [["Group", "cache-invalidation"], ["Redis outage", "capped exponential backoff, never gives up"], ["Unexpected error", "bounded retries, then DLT"], ["Rules", "revision rises: invalidate; equal revision: skip and count; delete: before.revision + 1; tombstone: ignore and count"]],
      files: [AT + "cdc/CdcCacheInvalidationConsumer.java", AT + "cdc/CdcConsumerConfiguration.java", AT + "cdc/DebeziumChangeParser.java"],
      inv: ["duplicates and older revisions are harmless (the fence never lowers)", "no record is acknowledged before the Redis step succeeded"],
      fail: "Redis unavailable: retried with backoff and a lag alert. Poison record: dead-lettered.", exp: ["E01", "E09", "E10", "E11"] },
    { id: "fence", lane: "A", c: 5, r: "a1", t: "Redis fence + L2", s: ["rc-invalidate.lua", "monotonic"], kind: "cache", hl: ["redis"], live: ["redis", "fence"],
      what: "A Lua script atomically raises the per-event revision fence and removes the L2 entry. Population with an older revision is rejected by rc-populate.lua.",
      config: [["Script", "readcache/rc-invalidate.lua"], ["L2 TTL", "180 s +/- 20 %"]],
      files: [A + "resources/redis/readcache/rc-invalidate.lua", AT + "readcache/RedisReadCache.java"],
      inv: ["the fence only moves forward", "a stale rebuild can never repopulate L2"], fail: "Redis down: reads fall back to PostgreSQL, invalidation consumer retries.", exp: ["E01", "E09", "E10", "E11", "E15"] },
    { id: "pubsub", lane: "A", c: 6, r: "a1", t: "Redis Pub/Sub", s: ["invalidation", "channel"], kind: "cache", hl: ["redis"], live: ["pubsub"],
      what: "Broadcast to every replica so each one clears its in-process L1. Delivery is best effort.",
      config: [["Subscriber", "CacheInvalidationSubscriber in every replica"]],
      files: [AT + "readcache/CacheInvalidationSubscriber.java"], inv: ["a lost message is healed, never silently kept"],
      fail: "A lost message leaves one L1 stale until the anti-entropy sweep (3 s) or the L1 TTL (15 s).", exp: ["E11"] },
    { id: "l1", lane: "A", c: 7, r: "a1", t: "Caffeine L1", s: ["every replica", "in-process"], kind: "cache", hl: ["caffeine"], live: ["caffeine", "replicas", "l1"],
      what: "Per-JVM cache of the event detail. It is cleared by the invalidation message or by its own recovery paths.",
      config: [["L1 TTL", "15 s (final staleness bound)"]], files: [AT + "readcache/CaffeineEventCache.java"],
      inv: ["bounded staleness, never strong consistency", "cached data never authorizes a registration"], fail: "Stale for at most the sweep interval or the TTL.", exp: ["E01", "E11"] },
    { id: "relay", lane: "A", c: 2, r: "a2", t: "Polling relay", s: ["relay / BOTH mode", "200 ms, fallback"], kind: "fallback", hl: ["postgres", "redis"], live: ["relay"],
      what: "The original invalidation path: polls cache_invalidation_outbox, applies rc-invalidate.lua and publishes. Kept as verified fallback and as comparison mode.",
      config: [["Mode switch", "activity.read-cache.invalidation.mode = OUTBOX_RELAY | CDC | BOTH"], ["Poll", "200 ms per replica"]],
      files: [AT + "readcache/CacheInvalidationRelay.java", A + "resources/db/migration/V4__event_revision_and_cache_outbox.sql"],
      inv: ["works with no Kafka at all"], fail: "Costs about 5 statements per second per replica when idle (compare in E15).", exp: ["E15"] },
    { id: "dlt_a", lane: "A", c: 4, r: "a2", t: "Dead letter", s: ["group_events.DLT"], kind: "topic", hl: ["kafka"], live: ["dlt-cache"],
      what: "Records the cache consumer could not process after bounded retries. Kept for operators and lab replay.",
      config: [["Topic", "otc.public.group_events.DLT"], ["Partitions", "1"]], files: [AT + "cdc/CdcConsumerConfiguration.java"],
      inv: ["a record is dead-lettered, never dropped"], fail: "Unresolved records stay identifiable.", exp: ["E13"] },
    { id: "sweep", lane: "A", c: 6, r: "a2", t: "Anti-entropy", s: ["L1Reconciler", "sweep every 3 s"], kind: "recovery", hl: ["caffeine", "redis"], live: ["sweep"],
      what: "Compares each replica's L1 with the Redis fence and drops older entries. This is the recovery path for lost Pub/Sub messages and disconnected JVMs.",
      config: [["Interval", "activity.read-cache.reconcile.interval-ms = 3000"]], files: [AT + "readcache/L1Reconciler.java"],
      inv: ["runs in every invalidation mode"], fail: "If it stops, staleness is bounded by the L1 TTL.", exp: ["E11"] },
    { id: "ttl", lane: "A", c: 7, r: "a2", t: "L1 TTL", s: ["15 s", "final bound"], kind: "recovery", hl: ["caffeine"], live: [],
      what: "The last line of defence: whatever else fails, an L1 entry expires after its TTL.", config: [["TTL", "15 s"]],
      files: [AT + "readcache/ReadCacheProperties.java"], inv: ["staleness is bounded"], fail: "n/a (passive).", exp: ["E08", "E11"] },

    { id: "lua", lane: "B", c: 0, r: "b1", t: "Redis Lua", s: ["admission", "the authority"], kind: "cache", hl: ["redis"], live: ["redis"],
      what: "Atomic admission: duplicate check, event status and window, seat counter, admitted set and stream entry. Unchanged by the event-driven work and independent of Kafka.",
      config: [["Script", "redis/admit-group-event.lua"]], files: [A + "resources/redis/admit-group-event.lua", AT + "redis/GroupEventSeatStore.java"],
      inv: ["no oversell", "no duplicate admission"], fail: "Redis down: admission fails with 503, never a wrong answer.", exp: ["E17"] },
    { id: "streams", lane: "B", c: 1, r: "b1", t: "Redis Streams", s: ["internal queue", "unchanged"], kind: "cache", hl: ["redis"], live: ["streams"],
      what: "The internal registration work queue with retries, pending reclaim, dead letter and compensation. It stays; Kafka is the cross-service transport.",
      config: [["Decision", "ADR-1: keep Streams internally, Kafka between services"]], files: [AT + "redis/GroupEventRegistrationConsumer.java"],
      inv: ["every admitted request reaches a terminal state"], fail: "Kafka down does not affect it.", exp: ["E17"] },
    { id: "fulfil", lane: "B", c: 2, r: "b1", t: "Fulfil consumer", s: ["Registration", "FulfillmentService"], kind: "consumer", hl: ["postgres"], live: [],
      what: "Reads the stream and writes the registration in PostgreSQL.", config: [],
      files: [AT + "service/RegistrationFulfillmentService.java", AT + "service/EventRegistrationService.java"],
      inv: ["guarded UPDATE keeps seats_taken <= capacity"], fail: "Unacknowledged entries are reclaimed.", exp: ["E17"] },
    { id: "reg_tx", lane: "B", c: 3, r: "b1", t: "Registration tx", s: ["confirm / cancel", "one transaction"], kind: "store", hl: ["postgres"], live: ["postgres"],
      what: "The business transaction that confirms or cancels a registration. It also inserts the domain event row, so a commit without an event and an event without a commit cannot happen.",
      config: [["Writer", "DomainOutboxWriter / DomainOutboxRecorder"]], files: [AT + "events/DomainOutboxWriter.java", AT + "events/DomainOutboxRecorder.java", AT + "service/RegistrationFulfillmentService.java"],
      inv: ["OUTBOX_EVENT_FOR_EVERY_COMMIT", "NO_EVENT_FOR_ROLLBACK"], fail: "A rollback leaves no outbox row.", exp: ["E02", "E03", "E17"] },
    { id: "outbox", lane: "B", c: 4, r: "b1", t: "Domain outbox", s: ["registration_", "domain_outbox"], kind: "store", hl: ["postgres"], live: ["outbox"],
      what: "Table written in the same transaction as the business change. Debezium reads its INSERTs; retention deletes are never published.",
      config: [["Columns", "id, aggregatetype, aggregateid, type, payload, aggregate_version, schema_version, ..."], ["Retention", "24 h scheduled cleanup"], ["Publication", "dbz_outbox_pub (INSERT only)"]],
      files: [A + "resources/db/migration/V5__registration_domain_outbox.sql", AT + "events/DomainOutboxMaintenance.java", AT + "events/RegistrationEventEnvelope.java"],
      inv: ["envelope schemaVersion 1; participantRef is a pseudonymous subject, never a name or e-mail"], fail: "Kafka down: rows wait here and flow later.", exp: ["E03", "E17"] },
    { id: "wal_b", lane: "B", c: 5, r: "b1", t: "WAL + slot", s: ["dbz_outbox_slot", "pub dbz_outbox_pub"], kind: "store", hl: ["wal"], live: ["outbox-slot"],
      what: "Separate slot and publication for the domain outbox, so the two pipelines never share a position.",
      config: [["Slot", "dbz_outbox_slot"]], files: [D + "postgres/init-cdc.sql", D + "connectors/otc-domain-outbox.json"],
      inv: ["per-connector slot"], fail: "Same retention rules as the cache slot.", exp: ["E08", "E17"] },
    { id: "dbz_outbox", lane: "B", c: 6, r: "b1", t: "Outbox Router", s: ["connector", "otc-domain-outbox"], kind: "connector", hl: ["debezium"], live: ["otc-domain-outbox", "debezium", "connector"],
      what: "Debezium Outbox Event Router: turns an outbox INSERT into a Kafka message on events.<aggregatetype>, keyed by aggregate id, with the envelope as value and ids in headers.",
      config: [["Router", "io.debezium.transforms.outbox.EventRouter"], ["Topic", "events.${routedByValue}"], ["Headers", "eventId, eventType, schemaVersion, aggregateVersion, occurredAt, correlationId"]],
      files: [D + "connectors/otc-domain-outbox.json", D + "samples/registration-outbox-message.json"],
      inv: ["updates are ignored, deletes produce nothing"], fail: "Down: events wait in the outbox; at-least-once on restart (a few seconds may replay).", exp: ["E03", "E08", "E17"] },
    { id: "topic_ev", lane: "B", c: 7, r: "b1", t: "Kafka topic", s: ["events.", "Registration"], kind: "topic", hl: ["kafka"], live: ["topic-events", "kafka"],
      what: "Domain events keyed by registration id: the events of one registration are totally ordered inside a partition; there is no order across aggregates.",
      config: [["Partitions", "3"], ["Key", "registration id"]], files: [D + "kafka/create-topics.sh"],
      inv: ["ordering per aggregate only"], fail: "Retries or replay can reorder, hence the projection version guard.", exp: ["E07", "E09"] },
    { id: "notif", lane: "B", c: 7, r: "b2", t: "Notification svc", s: ["consumer group", "notification-service"], kind: "consumer", hl: ["consumer"], live: ["notification-service", "consumer"],
      what: "Consumes events.Registration. Retry in place with seek-back (no retry topics): infrastructure errors forever with capped backoff, permanent errors bounded then dead letter.",
      config: [["Group", "notification-service"], ["Port", "8087"], ["Database", "notification_db"], ["Error handler", "DefaultErrorHandler with classified back-off"]],
      files: [N + "consumer/RegistrationEventListener.java", N + "config/KafkaConsumerConfig.java", N + "consumer/FailureClassifier.java"],
      inv: ["at-least-once delivery"], fail: "Crash after commit and before ack redelivers the record; the inbox rejects it.", exp: ["E04", "E05", "E06", "E13"] },
    { id: "inbox_tx", lane: "B", c: 6, r: "b2", t: "One transaction", s: ["inbox + projection", "+ notification intent"], kind: "store", hl: ["inbox"], live: ["inbox"],
      what: "INSERT inbox_events ON CONFLICT DO NOTHING; upsert registration_projection WHERE aggregate_version < new; INSERT notification_intents ON CONFLICT DO NOTHING. All three commit together.",
      config: [["Inbox key", "PRIMARY KEY (consumer, event_id)"], ["Projection guard", "aggregate_version < :new"], ["Mode", "INBOX (UNSAFE_NO_INBOX only for the lab baseline)"]],
      files: [N + "consumer/InboxEventProcessor.java", "Project/Backend/notification-service/src/main/resources/db/migration/V1__inbox_projection_notification_intents.sql"],
      inv: ["NO_DUPLICATE_EFFECT", "NO_STATE_REGRESSION", "effectively-once effect, never global exactly-once"], fail: "A rollback leaves no inbox row, so the redelivery is processed.", exp: ["E04", "E05", "E06", "E09"] },
    { id: "ack", lane: "B", c: 5, r: "b2", t: "Offset ack", s: ["only after the", "commit"], kind: "consumer", hl: ["consumer"], live: [],
      what: "The Kafka offset is committed only after the database transaction committed.", config: [],
      files: [N + "consumer/RegistrationEventListener.java"], inv: ["no acknowledgement before the effect is durable"], fail: "Halt between commit and ack means one duplicate delivery (E06).", exp: ["E06"] },
    { id: "dlt_b", lane: "B", c: 3, r: "b2", t: "Dead letter", s: ["events.Registration", ".DLT"], kind: "topic", hl: ["kafka"], live: ["dlt-events"],
      what: "Non-retryable records (invalid envelope, unsupported schemaVersion) and exhausted retries.", config: [["Topic", "events.Registration.DLT"]],
      files: [N + "consumer/DltRecoverer.java", N + "lab/DltReplayService.java"], inv: ["UNRESOLVED_EVENTS_IDENTIFIABLE"], fail: "Replay is a lab operation.", exp: ["E13"] }
  ];

  /* Edges: p = polyline points; dash = recovery / fallback path. */
  function bx(c) { return cx(c) + 120; }
  function mid(r) { return ROW[r] + 40; }
  var EDGES = [
    { f: "pg_ge", t: "wal", p: [[bx(0), mid("a1")], [cx(1), mid("a1")]], l: "WAL" },
    { f: "wal", t: "dbz_cache", p: [[bx(1), mid("a1")], [cx(2), mid("a1")]] },
    { f: "dbz_cache", t: "topic_cdc", p: [[bx(2), mid("a1")], [cx(3), mid("a1")]] },
    { f: "topic_cdc", t: "cg_cache", p: [[bx(3), mid("a1")], [cx(4), mid("a1")]] },
    { f: "cg_cache", t: "fence", p: [[bx(4), mid("a1")], [cx(5), mid("a1")]] },
    { f: "fence", t: "pubsub", p: [[bx(5), mid("a1")], [cx(6), mid("a1")]] },
    { f: "pubsub", t: "l1", p: [[bx(6), mid("a1")], [cx(7), mid("a1")]] },
    { f: "pg_ge", t: "relay", p: [[cx(0) + 60, ROW.a1 + 80], [cx(0) + 60, mid("a2")], [cx(2), mid("a2")]], dash: 1, l: "outbox table" },
    { f: "relay", t: "fence", p: [[cx(2) + 60, ROW.a2], [cx(2) + 60, 182], [cx(5) + 60, 182], [cx(5) + 60, ROW.a1 + 80]], dash: 1, l: "fallback mode" },
    { f: "cg_cache", t: "dlt_a", p: [[cx(4) + 60, ROW.a1 + 80], [cx(4) + 60, ROW.a2]], dash: 1 },
    { f: "sweep", t: "l1", p: [[cx(6) + 60, ROW.a2], [cx(6) + 60, 190], [cx(7) + 30, 190], [cx(7) + 30, ROW.a1 + 80]], dash: 1, l: "recovery" },
    { f: "ttl", t: "l1", p: [[cx(7) + 90, ROW.a2], [cx(7) + 90, ROW.a1 + 80]], dash: 1 },
    { f: "lua", t: "streams", p: [[bx(0), mid("b1")], [cx(1), mid("b1")]] },
    { f: "streams", t: "fulfil", p: [[bx(1), mid("b1")], [cx(2), mid("b1")]] },
    { f: "fulfil", t: "reg_tx", p: [[bx(2), mid("b1")], [cx(3), mid("b1")]] },
    { f: "reg_tx", t: "outbox", p: [[bx(3), mid("b1")], [cx(4), mid("b1")]], strong: 1 },
    { f: "outbox", t: "wal_b", p: [[bx(4), mid("b1")], [cx(5), mid("b1")]] },
    { f: "wal_b", t: "dbz_outbox", p: [[bx(5), mid("b1")], [cx(6), mid("b1")]] },
    { f: "dbz_outbox", t: "topic_ev", p: [[bx(6), mid("b1")], [cx(7), mid("b1")]] },
    { f: "topic_ev", t: "notif", p: [[cx(7) + 60, ROW.b1 + 80], [cx(7) + 60, ROW.b2]] },
    { f: "notif", t: "inbox_tx", p: [[cx(7), mid("b2")], [bx(6), mid("b2")]] },
    { f: "inbox_tx", t: "ack", p: [[cx(6), mid("b2")], [bx(5), mid("b2")]] },
    { f: "notif", t: "dlt_b", p: [[cx(7) + 60, ROW.b2 + 80], [cx(7) + 60, 622], [cx(3) + 60, 622], [cx(3) + 60, ROW.b2 + 80]], dash: 1, l: "non-retryable / exhausted" }
  ];

  /* GET /api/events/live reports only these; every other component is "not instrumented" (no live badge). */
  var LIVE_KEYS = { wal: ["dbz_cache_slot"], wal_b: ["dbz_outbox_slot"], dbz_cache: ["otc-cache-cdc"], dbz_outbox: ["otc-domain-outbox"], topic_cdc: ["kafka"], topic_ev: ["kafka"], cg_cache: ["cdc-consumer"], notif: ["notification-service"], outbox: ["outbox"], l1: ["replicas"] };
  NODES.forEach(function (n) { n.live = LIVE_KEYS[n.id] || []; });

  var STATE_COLORS = { running: "#56d364", paused: "#e3c94a", stopped: "#ff7b72", degraded: "#ffb04d", recovered: "#39d0d8", unknown: "#9aa7b4" };
  var STATE_ORDER = ["running", "paused", "stopped", "degraded", "recovered", "unknown"];

  var KPIS = [
    ["httpAccepted", "HTTP accepted", "Join requests answered 202/200 by the API (counted by the lab client)."],
    ["redisAdmitted", "Redis admitted", "Requests admitted by the Redis Lua script."],
    ["confirmedRegistrations", "Confirmed registrations", "Registrations in status CONFIRMED in PostgreSQL."],
    ["expectedLogicalEvents", "Expected logical events", "How many domain events the experiment's own design says must exist."],
    ["committedOutboxRows", "Committed outbox rows", "Rows in registration_domain_outbox committed during the run."],
    ["physicalKafkaRecords", "Physical Kafka records", "Records actually present on the topic. May exceed logical events: delivery is at-least-once."],
    ["uniqueLogicalEvents", "Unique logical events", "Distinct eventId values seen on the topic."],
    ["inboxRows", "Inbox rows", "Rows in inbox_events: one per logical event the consumer processed."],
    ["businessEffects", "Business effects", "Persisted effects (notification intents / projection changes). Must equal unique logical events."],
    ["duplicateDeliveries", "Duplicate deliveries", "Physical records minus unique logical events. Tolerated; their effects must be zero."],
    ["missingEvents", "Missing events", "Expected events never observed downstream. Must be 0.", "zero-good"],
    ["dltRecords", "DLT records", "Records in the dead-letter topics."],
    ["peakConsumerLag", "Peak consumer lag", "Largest observed consumer-group lag (records)."],
    ["recoverySeconds", "Recovery seconds", "Seconds from the end of the fault to a drained backlog."],
    ["cdcCapturedEvents", "CDC captured events", "Change records Debezium reported for the captured table."],
    ["fenceAdvancements", "Fence advancements", "Times the Redis fence moved forward."],
    ["staleRejected", "Stale rejected", "Cache populations refused because their revision was behind the fence."]
  ];
  var LATENCY = [
    ["commitToCdc", "Commit to CDC capture"], ["cdcToKafka", "CDC capture to Kafka record"], ["kafkaToConsumer", "Kafka record to consumer"],
    ["consumerToEffect", "Consumer to committed effect"], ["commitToFence", "Commit to fence advanced"], ["endToEnd", "End to end"]
  ];
  var STAGE_LABEL = {
    business_tx_commit: "Business transaction committed", outbox_row: "Outbox row written", cdc_captured: "Debezium captured the change",
    kafka_record: "Kafka record written", consumer_received: "Consumer received the record", inbox_tx: "Inbox transaction started",
    effect_committed: "Effect committed", offset_ack: "Offset acknowledged", duplicate_rejected: "Duplicate rejected",
    fence_advanced: "Redis fence advanced", l1_invalidated: "L1 invalidated"
  };
  var STAGE_FAMILY = { business_tx_commit: "tx", outbox_row: "tx", cdc_captured: "cdc", kafka_record: "kafka", consumer_received: "consumer", inbox_tx: "consumer", effect_committed: "consumer", offset_ack: "consumer", duplicate_rejected: "dup", fence_advanced: "cache", l1_invalidated: "cache" };
  var FAMILY_COLOR = { tx: "#6cb6ff", cdc: "#b392f0", kafka: "#ffb04d", consumer: "#56d364", dup: "#ff7b72", cache: "#39d0d8" };

  /* The 18 experiments of the brief. The title comes from GET /api/scenarios; nothing is invented here. */
  var EXPERIMENT_IDS = [];
  for (var i = 1; i <= 18; i++) EXPERIMENT_IDS.push("E" + (i < 10 ? "0" : "") + i);

  PL.evc = {
    NODES: NODES, EDGES: EDGES, ROW: ROW, STATE_COLORS: STATE_COLORS, STATE_ORDER: STATE_ORDER, KPIS: KPIS, LATENCY: LATENCY,
    STAGE_LABEL: STAGE_LABEL, STAGE_FAMILY: STAGE_FAMILY, FAMILY_COLOR: FAMILY_COLOR, EXPERIMENT_IDS: EXPERIMENT_IDS,
    isEventsId: function (id) { return /^E\d\d$/.test(String(id || "")); }
  };
})();
