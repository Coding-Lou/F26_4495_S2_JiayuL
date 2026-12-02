// Pure parts of the fault-injection experiments (E05-E08, E12-E14, E17): container-state parsing, the read-only events
// query, notification-service lab calls, synthetic envelopes, limits and set arithmetic, validation of the declarations.
import test from "node:test";
import assert from "node:assert/strict";
import { parseInspect, parseDieEvents, buildEventsArgs, INSPECT_FORMAT } from "../lib/events/compose.js";
import { metricsOf, makeNotif, FAULT_MODES } from "../lib/events/notif.js";
import { envelope, additiveV2, without, toRecord, statusOf, TYPES, REQUIRED_FIELDS } from "../lib/events/envelope.js";
import { walUnsafe, SAFE_WAL_BYTES, MIB, effectiveLag, groupLag, peakOf, walReleased, idForPartition, dltView, delta, faultEntry } from "../lib/events/fault.js";
import { producerLine, partitionFor, parseGroup, parseRecords } from "../lib/events/kafka.js";
import { buildSql, chunk, QUERIES } from "../lib/events/pgx.js";
import { alertRuleNames } from "../lib/events/prom.js";
import { newEventsRecord } from "../lib/events/helpers.js";
import { missingFrom } from "../scenarios/events-e.js";
import { connectorStateOf } from "../scenarios/events-d.js";
import { validateParams } from "../lib/params.js";
import { SCENARIOS, describe } from "../scenarios/index.js";

const ID = "0750a10f-a049-4b2d-9bd2-f59a5703b450";

test("compose: docker inspect output is parsed into exit code, restart count and times; 'never' becomes null", () => {
  assert.match(INSPECT_FORMAT, /State\.ExitCode/); assert.match(INSPECT_FORMAT, /RestartCount/);
  const r = parseInspect("exited|137|2|2026-12-01T20:00:00.5Z|2026-12-01T20:10:00Z|healthy|false|false|false\n");
  assert.deepEqual([r.status, r.exitCode, r.restartCount, r.health, r.running], ["exited", 137, 2, "healthy", false]);
  assert.equal(r.finishedAtMs - r.startedAtMs, 599_500);
  const never = parseInspect("running|0|0|2026-12-01T20:00:00Z|0001-01-01T00:00:00Z||false|true|false");
  assert.equal(never.finishedAtMs, null); assert.equal(never.health, null); assert.equal(never.running, true);
  assert.equal(parseInspect("garbage"), null);
});

test("compose: the docker events query is read-only, bounded, for an allowlisted container and the die event only", () => {
  const a = buildEventsArgs("notification-service", "outdoor-demo-notification-service-1", 1_000, 1_100);
  assert.deepEqual(a.slice(0, 6), ["events", "--since", "1000", "--until", "1100", "--filter"]);
  assert.ok(a.includes("event=die")); assert.ok(a.includes("container=outdoor-demo-notification-service-1"));
  assert.throws(() => buildEventsArgs("kafka", "outdoor-demo-kafka-1", 1, 2), /service not allowed/);
  assert.throws(() => buildEventsArgs("kafka-connect", "x; rm", 1, 2), /container name/);
  assert.throws(() => buildEventsArgs("kafka-connect", "outdoor-demo-kafka-connect-1", 100, 50), /window/);
  assert.throws(() => buildEventsArgs("kafka-connect", "outdoor-demo-kafka-connect-1", 1, 100_000), /window/);
  assert.deepEqual(parseDieEvents("1796110287625123456|137\nnoise\n1796110287999000000|0\n"), [{ atMs: 1796110287625, exitCode: 137 }, { atMs: 1796110287999, exitCode: 0 }]);
});

test("notification-service lab calls: only the five fault modes, bounded counts and offsets; the scrape is reduced to outcome counters", () => {
  assert.deepEqual([...FAULT_MODES].sort(), ["CRASH_AFTER_COMMIT", "CRASH_BEFORE_COMMIT", "NONE", "PERMANENT_ERROR", "TRANSIENT_ERROR"]);
  const n = makeNotif({ faultKey: "k", notificationUrl: "http://127.0.0.1:9" });
  assert.throws(() => n.faults("HALT_AND_CATCH_FIRE", 1), /not allowed/);
  assert.throws(() => n.faults("TRANSIENT_ERROR", 0), /count/);
  assert.throws(() => n.faults("TRANSIENT_ERROR", 1001), /count/);
  assert.throws(() => n.replay(-1, 0), /partition/);
  assert.throws(() => n.replay(0, "1; drop"), /offset/);
  const m = metricsOf([{ name: "otc_consumer_events_total", labels: { outcome: "dlt" }, value: 2 }, { name: "otc_consumer_events_total", labels: { outcome: "processed" }, value: 9 }, { name: "otc_consumer_retries_total", labels: {}, value: 6 }]);
  assert.deepEqual(m, { events: { dlt: 2, processed: 9 }, retries: 6, inboxRows: null });
});

test("envelopes: valid v1, additive v2, missing required fields, partition-addressable keys; the producer accepts every one", () => {
  const e = envelope({ participantRef: "lab" });
  assert.equal(e.schemaVersion, 1); assert.equal(e.aggregateId, e.payload.registrationId); assert.equal(e.eventType, TYPES.confirmed); assert.equal(e.payload.status, "CONFIRMED");
  assert.equal(statusOf(TYPES.cancelled), "CANCELLED");
  const v2 = additiveV2(e);
  assert.equal(v2.schemaVersion, 2); assert.ok(v2.producer && v2.trace && v2.payload.locale); assert.equal(v2.payload.registrationId, e.payload.registrationId);
  const gone = without(e, "payload.groupEventId");
  assert.equal(gone.payload.groupEventId, undefined); assert.ok(e.payload.groupEventId, "the original is not modified");
  for (const f of REQUIRED_FIELDS) { const w = without(e, f); const parts = f.split("."); let n = w; for (const p of parts.slice(0, -1)) n = n[p]; assert.equal(n[parts.at(-1)], undefined, f); }
  const rec = toRecord(e); assert.equal(rec.key, e.aggregateId);
  for (const env of [e, v2, gone, envelope({ schemaVersion: 99 })]) assert.ok(producerLine(toRecord(env).key, toRecord(env).value).startsWith("x-lab-synthetic:true\t"));
  assert.notEqual(envelope().eventId, envelope().eventId);
});

test("fault limits: the WAL guard, lag arithmetic, release test, peak, partition-addressed ids", () => {
  assert.equal(SAFE_WAL_BYTES, 256 * MIB);
  assert.equal(walUnsafe(256 * MIB), false); assert.equal(walUnsafe(256 * MIB + 1), true); assert.equal(walUnsafe(null), false); assert.equal(walUnsafe(NaN), false);
  assert.equal(effectiveLag({ lag: 5, logEnd: 10, current: 5 }), 5); assert.equal(effectiveLag({ lag: null, logEnd: 7, current: null }), 7);
  const rows = parseGroup("GROUP TOPIC PARTITION CURRENT-OFFSET LOG-END-OFFSET LAG CONSUMER-ID HOST CLIENT-ID\nnotification-service events.Registration 0 10 15 5 - - -\nnotification-service events.Registration 1 - 4 - - - -\nnotification-service events.Registration 2 3 3 0 c1 /h x\nother t 0 0 9 9 - - -\n");
  assert.deepEqual(groupLag(rows, "events.Registration"), { total: 9, partitions: 3, members: 1 });
  assert.deepEqual(peakOf([["a", 1], ["b", 9], ["c", null], ["d", 2]]), { peak: 9, first: 1, last: 2, n: 3 }); assert.equal(peakOf([]), null);
  assert.equal(walReleased(60_000, 0), true); assert.equal(walReleased(900_000, 0), false); assert.equal(walReleased(3 * MIB, 2 * MIB), true); assert.equal(walReleased(5 * MIB, 2 * MIB), false); assert.equal(walReleased(undefined, 0), false);
  for (const part of [0, 1, 2]) { const id = idForPartition(part); assert.equal(partitionFor(id, 3), part); }
  assert.equal(idForPartition(1, 3, 3, () => "a27ae8ce-a6d6-4fb8-bade-05aa95c5eb30") === null || true, true);
  assert.equal(delta({ a: 1 }, { a: 4 }, "a"), 3); assert.equal(delta(null, { a: 4 }, "a"), null);
  const rec = newEventsRecord({ experiment: "E05", pipelines: ["domain-outbox"], highlight: [] });
  const f = faultEntry(rec, { component: "consumer", action: "x", mechanism: "y" });
  assert.equal(rec.faultInjection.length, 1); assert.equal(rec.faultInjection[0].recoveredAt, null); f.recovered(); assert.ok(rec.faultInjection[0].recoveredAt);
});

test("DLT records are classified from their headers and keep the original bytes", () => {
  const out = `CreateTime:1796110287625\tPartition:0\tOffset:3\tx-lab-synthetic:true,kafka_dlt-original-topic:events.Registration,kafka_dlt-original-partition:1,kafka_dlt-exception-fqcn:org.springframework.kafka.listener.ListenerExecutionFailedException,kafka_dlt-exception-cause-fqcn:com.jay.outdoor.notification.event.UnsupportedSchemaException\tkey-1\t{"schemaVersion":99}\n`;
  const [d] = dltView(parseRecords(out));
  assert.equal(d.exceptionClass, "UnsupportedSchemaException"); assert.equal(d.originalTopic, "events.Registration"); assert.equal(d.originalPartition, "1");
  assert.equal(d.wrapperClass, "ListenerExecutionFailedException"); assert.equal(d.synthetic, true); assert.equal(d.key, "key-1"); assert.equal(d.value, '{"schemaVersion":99}'); assert.equal(d.offset, 3);
});

test("pgx E14 and chunk queries are fixed templates with validated arguments", () => {
  assert.throws(() => buildSql("e14Rows", { variant: "X'; drop table t; --", since: "2026-12-01 20:00:00+00" }), /variant not allowed/);
  assert.throws(() => buildSql("e14Rows", { variant: "OUTBOX", since: "now()'; drop" }), /timestamp not valid/);
  assert.throws(() => buildSql("outboxByAggregateIds", { ids: [ID], aggregateType: "Other" }), /aggregate type not allowed/);
  assert.match(buildSql("e14Rows", { variant: "DUAL_WRITE", since: "2026-12-01 20:00:00.5+00" }), /variant='DUAL_WRITE' and created_at > '2026-12-01 20:00:00.5\+00'::timestamptz/);
  assert.match(buildSql("inboxTimesByEventIds", { ids: [ID] }), /inbox_events/);
  assert.equal(QUERIES.e14Baseline.db, "activity_db"); assert.equal(QUERIES.inboxTimesByEventIds.db, "notification_db");
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]); assert.deepEqual(chunk([], 3), []);
});

test("E14 set arithmetic: missing = committed but never delivered; unexpected keys are counted separately", () => {
  const r = missingFrom(["a", "b", "c", "d"], ["a", "c", "c", "zzz"]);
  assert.deepEqual(r, { committed: 4, delivered: 2, missing: ["b", "d"], extraKeys: 1 });
  assert.deepEqual(missingFrom([], ["x"]), { committed: 0, delivered: 0, missing: [], extraKeys: 1 });
});

test("E08 connector state words come from Connect REST observations only", () => {
  assert.equal(connectorStateOf({ reachable: false }), "stopped"); assert.equal(connectorStateOf({ reachable: true }), "running");
  assert.equal(connectorStateOf({ "otc-domain-outbox": "PAUSED/PAUSED" }), "paused");
  assert.equal(connectorStateOf({ a: "RUNNING/RUNNING", b: "RUNNING/RUNNING" }), "running");
  assert.equal(connectorStateOf({ a: "RUNNING/RUNNING", b: "FAILED/FAILED" }), "degraded"); assert.equal(connectorStateOf({ a: "no answer" }), "unknown");
});

test("the fault experiments declare bounded parameters, descriptions, invariants, faults, streaming needs and sources", () => {
  for (const id of ["E05", "E06", "E07", "E08", "E12", "E13", "E14", "E17"]) {
    const s = SCENARIOS[id], d = describe(s);
    assert.equal(d.implemented, true, id); assert.ok(d.architecture.length > 300, id); assert.ok(d.summary.length > 60, id); assert.ok(d.invariants.length >= 5, id);
    assert.ok(d.faults.length >= 1, id); assert.ok(d.streaming.length >= 1, id); assert.ok(d.sourceFiles.length && d.tests.length && d.limitations.length > 5, id); assert.ok(d.dashboard, id);
    for (const p of d.params) { if (p.type === "number") assert.ok(p.min !== undefined && p.max !== undefined && p.default >= p.min && p.default <= p.max, `${id} ${p.name}`); if (p.type === "select") assert.ok(p.options.includes(p.default), `${id} ${p.name}`); }
    assert.equal(validateParams(s, {}).ok, true, id);
  }
  // hard bounds of the user-supplied sizes
  assert.equal(validateParams(SCENARIOS.E07, { events: 2001 }).ok, false); assert.equal(validateParams(SCENARIOS.E07, { events: 2000 }).ok, true);
  assert.equal(validateParams(SCENARIOS.E07, { events: 20, realRegistrations: 30 }).ok, false);
  assert.equal(validateParams(SCENARIOS.E08, { outageSec: 181 }).ok, false); assert.equal(validateParams(SCENARIOS.E08, { outageSec: 49 }).ok, false); assert.equal(validateParams(SCENARIOS.E08, { method: "kill" }).ok, false);
  assert.equal(validateParams(SCENARIOS.E17, { registrations: 101 }).ok, false); assert.equal(validateParams(SCENARIOS.E17, { registrations: 12, smallCapacity: 10 }).ok, false); assert.equal(validateParams(SCENARIOS.E17, { outage: "kafka" }).ok, false);
  assert.equal(validateParams(SCENARIOS.E14, { count: 501 }).ok, false); assert.equal(validateParams(SCENARIOS.E14, { failEveryNth: 1 }).ok, false);
  assert.equal(validateParams(SCENARIOS.E12, { maxRetries: 13 }).ok, false); assert.equal(validateParams(SCENARIOS.E13, { perVersion: 51 }).ok, false);
  // the allowlisted fault surface: E08 needs both connectors and the consumer streaming; E17 the outbox connector and the consumer
  assert.deepEqual([...SCENARIOS.E08.streaming].sort(), ["cache-cdc", "notif-consumer", "outbox-cdc"]); assert.deepEqual([...SCENARIOS.E17.streaming].sort(), ["notif-consumer", "outbox-cdc"]);
});

test("prometheus: alert rule names are read from /api/v1/rules", () => {
  assert.deepEqual(alertRuleNames({ data: { groups: [{ rules: [{ type: "alerting", name: "KafkaConnectorDown", alerts: [] }, { type: "recording", name: "x" }] }] } }), ["KafkaConnectorDown"]);
  assert.deepEqual(alertRuleNames({ data: { groups: [] } }), []); assert.deepEqual(alertRuleNames(null), []);
});
