// Preflight of the event-driven experiments: retried reachability (slow is not down), the "pipeline is really streaming"
// evaluation (a connector that says RUNNING while its slot is inactive must be caught), and the declarations the UI reads.
import test from "node:test";
import assert from "node:assert/strict";
import { retrying, checkReachable, evaluateStreaming, describeProblems, recordComponent, STREAMING_NEEDS, httpProbe } from "../lib/events/preflight.js";
import { parseGroup } from "../lib/events/kafka.js";
import { newEventsRecord } from "../lib/events/helpers.js";
import { SCENARIOS, describe } from "../scenarios/index.js";

const noSleep = async () => {};

test("retrying: a probe that is slow at first passes on a later round and reports every round", async () => {
  let calls = 0;
  const r = await retrying(async () => { calls++; return calls < 3 ? { ok: false, detail: "timeout" } : { ok: true, detail: "answered" }; }, { rounds: 3, pauseMs: 1, sleepFn: noSleep });
  assert.equal(r.ok, true); assert.equal(calls, 3); assert.equal(r.rounds.length, 3);
});

test("retrying: only a failure that persists through every round fails; a throwing probe counts as a failed round", async () => {
  let calls = 0;
  const r = await retrying(async () => { calls++; if (calls === 1) throw new Error("socket hang up"); return { ok: false, detail: "HTTP 503" }; }, { rounds: 3, pauseMs: 1, sleepFn: noSleep });
  assert.equal(r.ok, false); assert.equal(calls, 3);
  assert.match(r.detail, /#1: error: socket hang up/); assert.match(r.detail, /#3: HTTP 503/);
});

test("retrying: an aborted run stops retrying instead of sleeping on", async () => {
  const ac = new AbortController(); let calls = 0;
  const r = await retrying(async () => { calls++; return { ok: false, detail: "x" }; }, { rounds: 5, pauseMs: 1, sleepFn: async () => ac.abort(), signal: ac.signal });
  assert.equal(r.ok, false); assert.equal(calls, 1);
});

test("checkReachable: slow services (late answer) do not block; the persistent one is named with what each round saw", async () => {
  const seen = { redis: 0, edge: 0 };
  const probes = {
    edge: async () => (++seen.edge < 3 ? { ok: false, detail: "no answer within 10000 ms" } : { ok: true, detail: "HTTP 200 in 9000 ms" }),
    keycloak: async () => ({ ok: true, detail: "HTTP 200" }),
    postgres: async () => ({ ok: true, detail: "pg_up = 1" }),
    redis: async () => { seen.redis++; return { ok: false, detail: "redis_up 0" }; },
  };
  const r = await checkReachable(probes, { rounds: 3, pauseMs: 1, sleepFn: noSleep });
  assert.equal(r.ok, false); assert.deepEqual(r.down, ["redis"]); assert.equal(seen.redis, 3);
  assert.equal(r.services.edge.ok, true, "a slow edge that answered on round 3 is UP");
  assert.match(r.services.redis.detail, /#3: redis_up 0/);
  const all = await checkReachable({ a: async () => ({ ok: true, detail: "" }) }, { rounds: 3, pauseMs: 1, sleepFn: noSleep });
  assert.equal(all.ok, true);
});

test("httpProbe: a refused connection is a failed probe, not an exception", async () => {
  const r = await httpProbe("http://127.0.0.1:9/", 1500);
  assert.equal(r.ok, false);
});

const healthyCache = () => ({
  connectors: { "otc-cache-cdc": { state: "RUNNING", tasks: [{ id: 0, state: "RUNNING" }] }, "otc-domain-outbox": { state: "RUNNING", tasks: [{ id: 0, state: "RUNNING" }] } },
  slots: { dbz_cache_slot: { active: true }, dbz_outbox_slot: { active: true } },
  groups: { "cache-invalidation": { members: 2 }, "notification-service": { members: 1 } },
  replicas: [{ name: "replica-1", mode: "CDC", consumerRunning: true }, { name: "replica-2", mode: "CDC", consumerRunning: true }],
  notifListener: { running: true },
});

test("streaming: everything running is ok and reports observed states per component", () => {
  const r = evaluateStreaming(healthyCache(), ["cache-cdc", "outbox-cdc", "notif-consumer"]);
  assert.equal(r.ok, true); assert.deepEqual(r.problems, []);
  assert.ok(r.states.some((s) => s.component === "debezium" && s.state === "running" && /pg_replication_slots\.active = true/.test(s.observedBy)));
});

test("streaming: a connector that says RUNNING while its replication slot is NOT active is caught, with the remedy", () => {
  const o = healthyCache(); o.slots.dbz_cache_slot.active = false;
  const r = evaluateStreaming(o, ["cache-cdc"]);
  assert.equal(r.ok, false);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0].reason, /RUNNING with task RUNNING but its replication slot dbz_cache_slot is NOT active/);
  assert.match(r.problems[0].remedy, /restart the Connect worker/);
  assert.equal(r.states.find((s) => s.component === "debezium").state, "degraded");
  assert.match(describeProblems(r.problems), /Remedy:/);
});

test("streaming: the outbox slot is checked separately from the cache slot, and unreadable slot state is not 'streaming'", () => {
  const o = healthyCache(); o.slots.dbz_outbox_slot.active = false;
  assert.equal(evaluateStreaming(o, ["cache-cdc"]).ok, true, "the cache pipeline does not depend on the outbox slot");
  assert.equal(evaluateStreaming(o, ["outbox-cdc"]).ok, false);
  const u = healthyCache(); u.slots.dbz_cache_slot.active = null;
  const r = evaluateStreaming(u, ["cache-cdc"]);
  assert.equal(r.ok, false); assert.match(r.problems[0].reason, /could not be read/);
});

test("streaming: paused or failed connector, a missing task, no group members and a replica not in CDC mode are each a problem", () => {
  let o = healthyCache(); o.connectors["otc-cache-cdc"].state = "PAUSED";
  assert.equal(evaluateStreaming(o, ["cache-cdc"]).states.find((s) => s.component === "debezium").state, "paused");
  o = healthyCache(); o.connectors["otc-cache-cdc"].tasks = [{ id: 0, state: "FAILED" }];
  assert.equal(evaluateStreaming(o, ["cache-cdc"]).ok, false);
  o = healthyCache(); o.connectors["otc-cache-cdc"].tasks = [];
  assert.equal(evaluateStreaming(o, ["cache-cdc"]).ok, false, "a connector without tasks does not stream");
  o = healthyCache(); o.connectors["otc-cache-cdc"] = null;
  assert.match(evaluateStreaming(o, ["cache-cdc"]).problems[0].reason, /does not report connector/);
  o = healthyCache(); o.groups["cache-invalidation"].members = 0;
  assert.match(evaluateStreaming(o, ["cache-consumer"]).problems[0].reason, /has no members/);
  o = healthyCache(); o.groups["cache-invalidation"].members = null;
  assert.match(evaluateStreaming(o, ["cache-consumer"]).problems[0].reason, /could not be read/);
  o = healthyCache(); o.replicas[1].mode = "OUTBOX_RELAY";
  assert.match(evaluateStreaming(o, ["cache-consumer"]).problems[0].reason, /replica-2 runs in invalidation mode OUTBOX_RELAY/);
  o = healthyCache(); o.replicas[0].consumerRunning = false;
  assert.match(evaluateStreaming(o, ["cache-consumer"]).problems[0].reason, /listener container is not running/);
  o = healthyCache(); o.replicas = [];
  assert.equal(evaluateStreaming(o, ["cache-consumer"]).ok, false);
});

test("streaming: the notification consumer needs group members AND a running listener; no need, no check", () => {
  let o = healthyCache(); o.notifListener = { running: false };
  assert.match(evaluateStreaming(o, ["notif-consumer"]).problems[0].reason, /listener is not running/);
  o = healthyCache(); o.groups["notification-service"].members = 0;
  assert.equal(evaluateStreaming(o, ["notif-consumer"]).ok, false);
  o = healthyCache(); o.notifListener = null;
  assert.equal(evaluateStreaming(o, ["notif-consumer"]).ok, false);
  assert.equal(evaluateStreaming({}, []).ok, true);
  for (const k of ["cache-cdc", "cache-consumer", "outbox-cdc", "notif-consumer"]) assert.ok(STREAMING_NEEDS[k]);
});

test("components timeline: one entry per component, states appended only when they change", () => {
  const rec = newEventsRecord({ experiment: "E01", pipelines: [], highlight: [] });
  recordComponent(rec, "debezium", "running", "Connect REST");
  recordComponent(rec, "debezium", "running", "Connect REST");
  recordComponent(rec, "debezium", "degraded", "slot inactive");
  recordComponent(rec, "redis", "running", "PING");
  assert.equal(rec.components.length, 2);
  assert.deepEqual(rec.components[0].timeline.map((t) => t.state), ["running", "degraded"]);
  assert.match(rec.components[0].note, /OBSERVED/);
});

test("kafka group describe: the consumer id column is parsed, '-' means no member", () => {
  const text = `GROUP TOPIC PARTITION CURRENT-OFFSET LOG-END-OFFSET LAG CONSUMER-ID HOST CLIENT-ID
cache-invalidation otc.public.group_events 0 83 83 0 consumer-cache-1-abc /172.21.0.5 consumer-cache-1
cache-invalidation otc.public.group_events 1 10 12 2 - - -`;
  const rows = parseGroup(text);
  assert.equal(rows[0].consumerId, "consumer-cache-1-abc"); assert.equal(rows[1].consumerId, "-"); assert.equal(rows[1].lag, 2);
});

test("every experiment declares faults (an array) and, when not implemented, a not-run reason; implemented ones declare what must stream", () => {
  for (const id of Object.keys(SCENARIOS).filter((k) => /^E\d\d$/.test(k))) {
    const d = describe(SCENARIOS[id]);
    assert.ok(Array.isArray(d.faults), `${id} faults`);
    for (const f of d.faults) assert.ok(f.component && f.action && f.mechanism, `${id} fault shape`);
    if (!d.implemented) assert.ok(typeof d.notRunReason === "string" && d.notRunReason.length > 5, `${id} notRunReason`);
    else { assert.equal(d.notRunReason, null); assert.ok(d.streaming.length >= 1, `${id} streaming`); for (const t of d.streaming) assert.ok(STREAMING_NEEDS[t], `${id} unknown need ${t}`); }
  }
});

test("E10 can run reader A on the consumer's own JVM or on the other one (parameter gateOn)", () => {
  const p = describe(SCENARIOS.E10).params.find((x) => x.name === "gateOn");
  assert.ok(p); assert.deepEqual(p.options, ["other", "consumer"]); assert.equal(p.default, "other");
});
