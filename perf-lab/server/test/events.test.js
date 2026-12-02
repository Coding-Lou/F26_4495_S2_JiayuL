// Pure parts of the event-driven lab: argument validation and allowlists (nothing arbitrary can be executed), record
// parsers, partitioning, query templates, result shaping. No process is started and no network is used.
import test from "node:test";
import assert from "node:assert/strict";
import { consumerArgs, offsetsArgs, groupArgs, producerArgs, producerLine, parseOffsets, parseRecords, parseGroup, murmur2, partitionFor, validTopic, validGroup, PRODUCE_TOPICS, READ_TOPICS, TOOLS } from "../lib/events/kafka.js";
import { validConnector, validAction, shapeStatus, CONNECTORS } from "../lib/events/connect.js";
import { buildArgs, SERVICES, ACTION_TABLE } from "../lib/events/compose.js";
import { buildSql, QUERIES } from "../lib/events/pgx.js";
import { buildQuery } from "../lib/events/prom.js";
import { lat, newEventsRecord, clockOffset, isolatedTimerMs, l1Invalidated, syntheticChange, digestCdc, stage, KPI_KEYS, LATENCY_KEYS } from "../lib/events/helpers.js";
import { renderEventsReport } from "../lib/report-events.js";
import { renderReport } from "../lib/report.js";
import { SCENARIOS, describe } from "../scenarios/index.js";
import { parseProm } from "../lib/metrics.js";

const ID = "0750a10f-a049-4b2d-9bd2-f59a5703b450";

test("kafka: only allowlisted topics, groups and bounded numbers are accepted", () => {
  assert.throws(() => consumerArgs({ topic: "__consumer_offsets", partition: 0, offset: 0, max: 1, timeoutMs: 1000 }), /topic not allowed/);
  assert.throws(() => consumerArgs({ topic: "events.Registration; rm -rf /", partition: 0, offset: 0, max: 1, timeoutMs: 1000 }), /topic not allowed/);
  assert.throws(() => consumerArgs({ topic: "events.Registration", partition: -1, offset: 0, max: 1, timeoutMs: 1000 }), /partition/);
  assert.throws(() => consumerArgs({ topic: "events.Registration", partition: "1", offset: 0, max: 1, timeoutMs: 1000 }), /partition/);
  assert.throws(() => consumerArgs({ topic: "events.Registration", partition: 0, offset: 0, max: 100000, timeoutMs: 1000 }), /max/);
  assert.throws(() => consumerArgs({ topic: "events.Registration", partition: 0, offset: 0, max: 1, timeoutMs: 5 }), /timeoutMs/);
  const a = consumerArgs({ topic: "events.Registration", partition: 1, offset: 5, max: 10, timeoutMs: 8000 });
  assert.ok(a.includes("--partition") && a.includes("1") && a.includes("events.Registration"));
  assert.ok(!a.some((x) => /[;&|`$]/.test(x)), "no shell metacharacters in the vector");
  assert.throws(() => offsetsArgs("nope"), /topic not allowed/);
  assert.throws(() => groupArgs("someone-else"), /group not allowed/);
  assert.deepEqual(groupArgs("cache-invalidation").slice(-2), ["--group", "cache-invalidation"]);
  for (const t of PRODUCE_TOPICS) assert.ok(producerArgs(t).includes(t));
  for (const t of ["events.Registration.DLT", "otc.public.group_events.DLT", "connect-offsets", "__consumer_offsets", "x"]) assert.throws(() => producerArgs(t), /topic not allowed/);
  assert.deepEqual([...PRODUCE_TOPICS].sort(), ["events.LabDirect", "events.LabOutbox", "events.Registration", "otc.public.group_events"]);
  assert.ok(READ_TOPICS.includes("events.Registration.DLT"));
  assert.equal(validTopic("events.LabOutbox"), "events.LabOutbox"); assert.equal(validGroup("notification-service"), "notification-service");
  assert.deepEqual(Object.keys(TOOLS).sort(), ["consumer", "groups", "offsets", "producer"]);
});

test("kafka: producer lines are single-line JSON with a restricted key and always synthetic", () => {
  const line = producerLine(`{"id":"${ID}"}`, '{"a":1}');
  assert.equal(line, `x-lab-synthetic:true\t{"id":"${ID}"}\t{"a":1}\n`);
  assert.throws(() => producerLine("k\tx", "{}"), /key/);
  assert.throws(() => producerLine("k\nx", "{}"), /key/);
  assert.throws(() => producerLine("key", "{\n}"), /single-line/);
  assert.throws(() => producerLine("key", "not json"), /valid JSON/);
  assert.throws(() => producerLine("key", ""), /single-line/);
  assert.throws(() => producerLine("key", `{"a":"${"x".repeat(9000)}"}`), /single-line/);
  assert.throws(() => producerLine("$(reboot)", "{}"), /key/);
});

test("kafka: parsers read real console-consumer, offsets and group output", () => {
  assert.deepEqual(parseOffsets("otc.public.group_events:0:74\notc.public.group_events:1:105\nnoise\n"), { 0: 74, 1: 105 });
  const out = `CreateTime:1796110287625\tPartition:1\tOffset:100\t__debezium.context.taskId:0,id:abc,eventType:RegistrationConfirmed\t{"id":"${ID}"}\t{"op":"u","after":{"revision":2}}\nProcessed a total of 1 messages\n`;
  const r = parseRecords(out);
  assert.equal(r.length, 1);
  assert.equal(r[0].timestamp, 1796110287625); assert.equal(r[0].partition, 1); assert.equal(r[0].offset, 100);
  assert.equal(r[0].headers.id, "abc"); assert.equal(r[0].headers.eventType, "RegistrationConfirmed");
  assert.equal(r[0].json.after.revision, 2); assert.ok(r[0].key.includes(ID));
  assert.equal(parseRecords("CreateTime:1\tPartition:0\tOffset:0\tNO_HEADERS\tk\t{}\n")[0].key, "k");
  assert.equal(parseGroup("GROUP TOPIC PARTITION CURRENT-OFFSET LOG-END-OFFSET LAG\ncache-invalidation otc.public.group_events 1 105 107 2 c a h\n").length, 1);
});

test("kafka: murmur2 partitioning matches the partition of a real captured Debezium record", () => {
  // deploy/event-driven/samples: key {"id":"a27ae8ce-..."} landed on partition 1 of 3.
  assert.equal(partitionFor('{"id":"a27ae8ce-a6d6-4fb8-bade-05aa95c5eb31"}', 3), 1);
  assert.equal(partitionFor('{"id":"0750a10f-a049-4b2d-9bd2-f59a5703b450"}', 3), 1);   // read back from the live broker (partition 1)
  assert.equal(typeof murmur2(Buffer.from("x")), "number");
});

test("connect: only the two connectors and the four actions", () => {
  assert.deepEqual([...CONNECTORS], ["otc-cache-cdc", "otc-domain-outbox"]);
  assert.throws(() => validConnector("../admin"), /not allowed/); assert.throws(() => validConnector("other"), /not allowed/);
  for (const a of ["pause", "resume", "restart"]) assert.equal(validAction(a), a);
  for (const a of ["delete", "config", "stop", "../x"]) assert.throws(() => validAction(a), /not allowed/);
  assert.deepEqual(shapeStatus({ connector: { state: "RUNNING", worker_id: "w" }, tasks: [{ id: 0, state: "RUNNING" }] }), { state: "RUNNING", worker: "w", tasks: [{ id: 0, state: "RUNNING", trace: undefined }] });
  assert.equal(shapeStatus(null), null);
});

test("compose: only kafka-connect and notification-service, only the fixed actions, never other services", () => {
  assert.deepEqual([...SERVICES], ["kafka-connect", "notification-service"]);
  assert.deepEqual(Object.keys(ACTION_TABLE).sort(), ["kill", "pause", "start", "stop", "unpause"]);
  for (const s of ["kafka", "postgres", "redis", "keycloak", "activity-service", "kafka-connect; ls", ""]) assert.throws(() => buildArgs(s, "stop", "outdoor-demo-x-1"), /service not allowed/);
  for (const a of ["rm", "exec", "restart", "stop --time 0", "down"]) assert.throws(() => buildArgs("kafka-connect", a, "outdoor-demo-x-1"), /action not allowed/);
  assert.throws(() => buildArgs("kafka-connect", "stop", "x; rm -rf /"), /container name/);
  assert.throws(() => buildArgs("kafka-connect", "stop", "--privileged"), /container name/);
  assert.deepEqual(buildArgs("kafka-connect", "kill", "outdoor-demo-kafka-connect-1"), ["kill", "outdoor-demo-kafka-connect-1"]);
  assert.deepEqual(buildArgs("notification-service", "pause", "outdoor-demo-notification-service-1"), ["pause", "outdoor-demo-notification-service-1"]);
});

test("pgx: only fixed templates; arguments must be UUIDs or listed slot names; every statement is a SELECT", () => {
  assert.throws(() => buildSql("dropEverything"), /unknown query/);
  assert.throws(() => buildSql("groupEvent", { id: "1'; drop table group_events; --" }), /not a uuid/);
  assert.throws(() => buildSql("slotState", { name: "other_slot" }), /slot not allowed/);
  assert.throws(() => buildSql("inboxByEventIds", { ids: [] }), /ids expected/);
  assert.throws(() => buildSql("inboxByEventIds", { ids: [ID, "x"] }), /not a uuid/);
  assert.match(buildSql("groupEvent", { id: ID }), new RegExp(ID));
  for (const [name, q] of Object.entries(QUERIES)) {
    const sql = q.sql({ id: ID, aggregateId: ID, ids: [ID], name: "dbz_cache_slot", variant: "OUTBOX", since: "2026-12-01 20:00:00.123456+00", aggregateType: "LabOutbox" });
    assert.match(sql, /^\s*select\b/i, name);
    assert.doesNotMatch(sql.replace(/'[^']*'/g, "''"), /\b(insert|update|delete|drop|truncate|alter|create|grant)\b/i, name);
    assert.ok(["activity_db", "notification_db"].includes(q.db));
  }
});

test("prometheus: fixed query templates and validated arguments", () => {
  assert.equal(buildQuery("groupLagSum", "cache-invalidation"), 'kafka_consumergroup_lag_sum{consumergroup="cache-invalidation"}');
  assert.equal(buildQuery("alerts"), "ALERTS");
  assert.throws(() => buildQuery("groupLagSum", 'x"} or vector(1) #'), /argument/);
  assert.throws(() => buildQuery("up{job=~\".*\"}"), /unknown query/);
});

test("helpers: latency summaries, clock offset, isolated timers, L1 test, synthetic change", () => {
  assert.equal(lat([]), null); assert.deepEqual(lat([10]), { n: 1, p50: 10, p95: 10, p99: 10, max: 10 });
  assert.deepEqual(lat([1, 2, 3, 4, NaN]), { n: 4, p50: 2, p95: 4, p99: 4, max: 4 });
  const off = clockOffset([{ t0: 1000, t1: 1040, serverNowMs: 1520 }, { t0: 2000, t1: 2010, serverNowMs: 2505 }]);
  assert.equal(off.offsetMs, 500); assert.equal(off.uncertaintyMs, 5);
  assert.equal(clockOffset([]), null);
  const a = { commitToReceived: { count: 5, sumSec: 1 } }, b = { commitToReceived: { count: 6, sumSec: 1.25 } }, c = { commitToReceived: { count: 7, sumSec: 1.5 } };
  assert.equal(isolatedTimerMs(a, b, "commitToReceived"), 250); assert.equal(isolatedTimerMs(a, c, "commitToReceived"), null);
  assert.equal(l1Invalidated({ l1: { present: false } }, 2), true); assert.equal(l1Invalidated({ l1: { present: true, revision: 1, watermark: 1 } }, 2), false);
  assert.equal(l1Invalidated({ l1: { present: true, revision: 1, watermark: 2 } }, 2), true); assert.equal(l1Invalidated(null, 2), false);
  const ch = syntheticChange({ id: ID, before: 11, after: 12, tsMs: 1796110000000 });
  assert.equal(ch.key, `{"id":"${ID}"}`);
  const v = JSON.parse(ch.value);
  assert.equal(v.op, "u"); assert.equal(v.before.revision, 11); assert.equal(v.after.revision, 12); assert.equal(v.source.ts_ms, 1796110000000); assert.equal(v.after.id, ID);
  assert.ok(!/[\t\r\n]/.test(ch.value));
  const d = digestCdc(parseProm('otc_cdc_latency_commit_to_fence_seconds_count{application="a"} 3\notc_cdc_latency_commit_to_fence_seconds_sum{application="a"} 1.5\notc_cdc_records_total{application="a",op="u",outcome="noop"} 4\notc_cache_invalidation_processed_total{application="a",source="pubsub"} 9\n'));
  assert.equal(d.commitToFence.count, 3); assert.equal(d.records["u/noop"], 4); assert.equal(d.processedPubsub, 9);
});

test("result shaping: the events object has every schema key with null for not measured", () => {
  const rec = newEventsRecord({ experiment: "E01", pipelines: ["cdc-cache"], highlight: ["kafka"] });
  assert.deepEqual(Object.keys(rec.kpis), KPI_KEYS); assert.ok(Object.values(rec.kpis).every((x) => x === null));
  for (const k of LATENCY_KEYS) assert.equal(rec.latencyMs[k], null);
  for (const k of ["trace", "components", "series", "comparison", "expectedVsObserved", "faultInjection", "observationWindow", "alerts", "notes", "variant", "pipelines", "architectureHighlight"]) assert.ok(k in rec, k);
  const s = stage("fence_advanced", null, "x"); assert.equal(s.at, null); assert.equal(s.source, "unavailable");
  assert.equal(stage("kafka_record", 1796110000000, "Kafka record timestamp").at, "2026-12-01T07:26:40.000Z");
});

test("report: an events result renders offline, escapes input, shows not measured instead of zero", () => {
  const rec = newEventsRecord({ experiment: "E01", pipelines: ["cdc-cache"], highlight: ["kafka"] });
  rec.latencyMs.semantics = "<script>alert(1)</script>";
  const html = renderReport({ schemaVersion: 1, kind: "events", runId: "r1", scenario: { id: "E01", title: "t" }, status: "PASS", startedAt: "a", endedAt: "b", durationMs: 1000, events: rec, invariants: [{ id: "X", name: "<b>n</b>", expected: "e", observed: "o", result: "PASS", source: "s", at: "t" }], environment: {}, limitations: ["l"], measurementGaps: [], config: {} });
  assert.ok(html.includes("RECORDED TEST RUN")); assert.ok(!html.includes("<script>alert(1)")); assert.ok(html.includes("not measured")); assert.ok(!html.includes("<b>n</b>"));
  assert.equal(typeof renderEventsReport, "function");
});

test("the event scenarios are registered: E01-E18 all implemented", () => {
  const ids = Object.keys(SCENARIOS).filter((k) => k.startsWith("E"));
  assert.deepEqual(ids, Array.from({ length: 18 }, (_, i) => `E${String(i + 1).padStart(2, "0")}`));
  for (const id of ids) {
    const s = SCENARIOS[id]; const d = describe(s);
    assert.equal(d.kind, "events"); assert.ok(d.architecture.length > 100, id); assert.ok(d.invariants.length >= 4, id); assert.ok(d.sourceFiles.length, id); assert.ok(d.tests.length, id); assert.ok(d.limitations.length, id); assert.ok(d.dashboard, id);
    assert.equal(d.implemented, true);
    for (const p of d.params) assert.ok(p.type !== "number" || (p.min !== undefined && p.max !== undefined), `${id} ${p.name}`);
  }
  assert.equal(describe(SCENARIOS.E16).key, "sustained-throughput");
  assert.equal(describe(SCENARIOS.E15).key, "relay-vs-cdc");
  assert.equal(describe(SCENARIOS.E18).key, "trigger-overhead");
  for (const id of ["E15", "E16", "E18"]) { const d = describe(SCENARIOS[id]); assert.ok(d.streaming.length, id); assert.equal(d.notRunReason, null, id); assert.ok(d.faults.length || id === "E16", id); }
});

test("live state: a value that could not be read is 'unavailable', never zero, and nothing is inferred", async () => {
  const { collectLive } = await import("../lib/events/live.js");
  const cfg = { activityBase: "http://127.0.0.1:9", faultKey: "k" };
  const prom = { instant: async () => null, scalar: () => null, alerts: async () => null };
  const connect = { status: async () => null };
  const notif = { configured: true, state: async () => ({ status: 0 }) };
  const live = await collectLive({ cfg, connect, prom, notif });
  assert.equal(live.kafka.brokers.status, "unavailable"); assert.equal(live.kafka.brokers.value, null);
  assert.equal(live.connect.reachable.value, false);
  assert.equal(live.connect.connectors["otc-cache-cdc"].status, "unavailable");
  assert.equal(live.slots.dbz_cache_slot.lagBytes.status, "unavailable");
  assert.equal(live.notificationService.listener.status, "unavailable");
  assert.equal(live.outbox.rows.status, "unavailable");
  assert.equal(live.replicas[0].invalidationMode.status, "unavailable");
  assert.equal(live.alerts.status, "unavailable");
});
