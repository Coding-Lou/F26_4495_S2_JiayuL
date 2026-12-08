// E15, E16, E18: statistics, mode-switch allowlist, host statistics parsers, open-loop bookkeeping, guard, WAL arithmetic,
// seat-record classification, scenario registration. No process is started and no network is used.
import test from "node:test";
import assert from "node:assert/strict";
import { median, pct, mean, mulberry32, erfc, mannWhitney, bootstrapMedianDiff, hodgesLehmann, compareSamples, signsAgree } from "../lib/events/compare.js";
import { buildSwitchArgs, MODES } from "../lib/events/modeswitch.js";
import { parseBytes, parseStats, summariseStats } from "../lib/events/hoststats.js";
import { invalidationMeters, meterDelta, summariseBlock } from "../scenarios/events-f.js";
import { ratesOf, scheduleSummary, deliveredRate, guardReason, e2eIntervals } from "../scenarios/events-g.js";
import { rotated, increments, idleRate, attributedWal, classifySeatRecords, VARIANTS, META_VARIANTS } from "../scenarios/events-h.js";
import { buildSql, QUERIES } from "../lib/events/pgx.js";
import { SCENARIOS, describe } from "../scenarios/index.js";

const ID = "0750a10f-a049-4b2d-9bd2-f59a5703b450";

// ---------------------------------------------------------------- statistics
test("compare: median, percentile, mean ignore non-finite values and return null when empty", () => {
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([1, 2, 3, 4]), 2.5); assert.equal(median([]), null); assert.equal(median([NaN, 5]), 5);
  assert.equal(pct([5, 1, 4, 2, 3, 10, 9, 8, 7, 6], 95), 10); assert.equal(pct([], 50), null);
  assert.equal(mean([1, 2, 3]), 2); assert.equal(mean([]), null);
});
test("compare: erfc matches known values and the Mann-Whitney test separates shifted samples", () => {
  assert.ok(Math.abs(erfc(0) - 1) < 1e-6); assert.ok(Math.abs(erfc(1) - 0.157299) < 1e-5); assert.ok(Math.abs(erfc(-1) - 1.842701) < 1e-5);
  const rnd = mulberry32(1); const a = Array.from({ length: 80 }, () => 100 + rnd() * 20), b = Array.from({ length: 80 }, () => 130 + rnd() * 20);
  const far = mannWhitney(a, b); assert.ok(far.p < 1e-6, `p ${far.p}`);
  const same = mannWhitney(a, a.map((v) => v + 0.0001)); assert.ok(same.p > 0.5, `p ${same.p}`);
  assert.equal(mannWhitney([1], [1, 2, 3]), null);
  const ties = mannWhitney([1, 1, 1, 1], [1, 1, 1, 1]); assert.equal(ties.p, 1);
});
test("compare: the bootstrap is repeatable and its interval excludes zero only for a real shift", () => {
  const rnd = mulberry32(5); const a = Array.from({ length: 100 }, () => 100 + rnd() * 50), b = Array.from({ length: 100 }, () => 100 + rnd() * 50);
  const x1 = bootstrapMedianDiff(a, b, { seed: 3 }), x2 = bootstrapMedianDiff(a, b, { seed: 3 });
  assert.deepEqual(x1, x2); assert.ok(x1.lo <= 0 && x1.hi >= 0, "same distribution: the interval contains 0");
  const shifted = b.map((v) => v + 40); const y = bootstrapMedianDiff(a, shifted, { seed: 3 }); assert.ok(y.lo > 0);
  assert.equal(bootstrapMedianDiff([], [1]), null);
  assert.ok(Math.abs(hodgesLehmann(a, shifted) - 40) < 15);
});
test("compare: compareSamples is resolved only when the interval excludes 0 AND p is small; direction comes from the data", () => {
  const rnd = mulberry32(9); const a = Array.from({ length: 120 }, () => 150 + rnd() * 40), same = Array.from({ length: 120 }, () => 150 + rnd() * 40);
  const none = compareSamples(a, same); assert.equal(none.resolved, false); assert.equal(none.direction, "not resolved"); assert.ok(none.reason);
  const slower = compareSamples(a, a.map((v) => v + 50)); assert.equal(slower.resolved, true); assert.equal(slower.direction, "b slower"); assert.ok(slower.diffMedian > 40);
  const faster = compareSamples(a.map((v) => v + 50), a); assert.equal(faster.direction, "b faster");
  assert.equal(compareSamples([1], [2, 3]).resolved, false);
});
test("compare: signsAgree needs the same non-zero sign everywhere", () => {
  assert.equal(signsAgree([1, 2, 3]), true); assert.equal(signsAgree([-1, -5]), true); assert.equal(signsAgree([1, -1]), false); assert.equal(signsAgree([]), false); assert.equal(signsAgree([0, 0]), false); assert.equal(signsAgree([1, NaN]), false);
});

// ---------------------------------------------------------------- mode switch allowlist
test("modeswitch: only two modes, two replicas, the one service, no other service", () => {
  assert.deepEqual([...MODES], ["OUTBOX_RELAY", "CDC"]);
  assert.throws(() => buildSwitchArgs("/r", "BOTH"), /mode not allowed/); assert.throws(() => buildSwitchArgs("/r", "CDC; rm"), /mode not allowed/); assert.throws(() => buildSwitchArgs("/r", "CDC", 3), /two replicas/);
  const a = buildSwitchArgs("/r", "CDC");
  assert.equal(a[0], "compose"); assert.ok(a.includes("--no-deps")); assert.ok(a.includes("activity-service=2")); assert.equal(a[a.length - 1], "activity-service");
  assert.ok(!a.some((x) => /kafka|postgres|redis|notification|connect/.test(x.replace(/deploy\/event-driven|docker-compose\.events\.yml/g, ""))));
  assert.ok(a.filter((x) => x === "-f").length === 3 && a.filter((x) => x === "--env-file").length === 3);
  assert.ok(!a.some((x) => /MODE|=CDC|=OUTBOX/.test(x) && !x.includes("activity-service=")), "the mode goes through the environment, not the arguments");
});

// ---------------------------------------------------------------- host statistics
test("hoststats: byte units, docker stats lines and the summary", () => {
  assert.equal(parseBytes("328MiB"), 328 * 1024 * 1024); assert.equal(parseBytes("1.5GiB"), Math.round(1.5 * 1024 ** 3)); assert.equal(parseBytes("12kB"), 12000); assert.equal(parseBytes("x"), null);
  const rows = parseStats("outdoor-demo-activity-service-1|3.46%|328MiB / 7.748GiB\nbad line\noutdoor-demo-kafka-1|--|450.6MiB / 768MiB");
  assert.equal(rows.length, 2); assert.equal(rows[0].cpuPercent, 3.46); assert.equal(rows[1].cpuPercent, null);
  const sum = summariseStats([{ rows: [{ name: "a", service: "activity-service", cpuPercent: 10, memBytes: 100 * 1048576 }] }, { rows: [{ name: "a", service: "activity-service", cpuPercent: 30, memBytes: 200 * 1048576 }] }, null]);
  assert.deepEqual(sum.a, { service: "activity-service", n: 2, cpuMean: 20, cpuMax: 30, memMeanMiB: 150 });
});

// ---------------------------------------------------------------- E15 pure parts
test("E15: invalidation meters per source, their delta and the block summary", () => {
  const text = [{ name: "otc_cache_invalidation_processed_total", labels: { source: "relay" }, value: 10 }, { name: "otc_cache_invalidation_processed_total", labels: { source: "pubsub" }, value: 4 }, { name: "otc_cache_invalidation_lag_seconds_count", labels: {}, value: 5 }, { name: "otc_cache_invalidation_lag_seconds_sum", labels: {}, value: 1 }];
  const a = invalidationMeters(text), b = invalidationMeters(text.map((s) => ({ ...s, value: s.value + (s.name.endsWith("count") ? 5 : s.name.endsWith("sum") ? 1 : 3) })));
  const d = meterDelta(a, b); assert.equal(d.bySource.relay, 3); assert.equal(d.bySource.pubsub, 3); assert.equal(d.lagCount, 5); assert.equal(d.lagMeanMs, 200); assert.equal(meterDelta(null, b), null);
  const blk = summariseBlock([{ converged: true, cold: false, fenceMs: 100, otherMs: 120, originMs: 110, bothMs: 125 }, { converged: true, cold: true, fenceMs: 1, otherMs: 1, originMs: 1, bothMs: 1 }, { converged: false, cold: false }]);
  assert.equal(blk.updates, 3); assert.equal(blk.converged, 2); assert.equal(blk.cold, 1); assert.equal(blk.fence.n, 1); assert.equal(blk.fence.p50, 100);
});

// ---------------------------------------------------------------- E16 pure parts
test("E16: rates presets, open-loop bookkeeping, delivered rate, guard, end-to-end intervals", () => {
  assert.deepEqual(ratesOf("5,10,20"), [5, 10, 20]); assert.deepEqual(ratesOf("5,x,400"), [5]); assert.deepEqual(ratesOf(""), []);
  const s = scheduleSummary([0, 1, 2, 250, 3], 2, 200); assert.equal(s.ticks, 7); assert.equal(s.started, 5); assert.equal(s.dropped, 2); assert.equal(s.lateStarts, 1); assert.equal(s.maxLateMs, 250);
  assert.equal(scheduleSummary([], 0, 100).maxLateMs, null);
  assert.equal(deliveredRate(300, 30), 10); assert.equal(deliveredRate(1, 0), null);
  assert.equal(guardReason({ load1: 10, retainedBytes: 1000 }), null); assert.match(guardReason({ load1: 14.5 }), /load/); assert.match(guardReason({ load1: 1, retainedBytes: 300 * 1024 * 1024 }), /retained WAL/); assert.equal(guardReason({ load1: NaN, retainedBytes: NaN }), null);
  const outbox = new Map([["a", 1000], ["b", 1000], ["c", 1000]]); const inbox = new Map([["a", { receivedAtMs: 1050, processedAtMs: 1100 }], ["b", { receivedAtMs: 1010, processedAtMs: null }]]);
  const e = e2eIntervals(outbox, inbox); assert.deepEqual(e.toProcessed, [100]); assert.deepEqual(e.toReceived, [50]); assert.deepEqual(e.handling, [50]); assert.equal(e.missing, 2);
});

// ---------------------------------------------------------------- E18 pure parts
test("E18: rotation, increments, idle rate, attributed WAL", () => {
  assert.deepEqual(rotated(["A", "B", "C"], 0), ["A", "B", "C"]); assert.deepEqual(rotated(["A", "B", "C"], 1), ["B", "C", "A"]); assert.deepEqual(rotated(["A", "B", "C"], 4), ["B", "C", "A"]);
  assert.deepEqual(increments(["A", "B", "C"]), [{ from: "A", to: "B" }, { from: "B", to: "C" }]); assert.deepEqual(increments(["A"]), []);
  assert.deepEqual([...VARIANTS], ["BARE", "OUTBOX", "TRIGGERS", "FULL"]); assert.deepEqual([...META_VARIANTS], ["BARE", "TRIGGERS", "FULL"]);
  assert.equal(idleRate({ lsnBytes: 1000, dbClockMs: 0 }, { lsnBytes: 3000, dbClockMs: 10_000 }), 200); assert.equal(idleRate({ lsnBytes: 1, dbClockMs: 5 }, { lsnBytes: 2, dbClockMs: 5 }), null);
  assert.equal(attributedWal(10_000, 200, 10), 8000); assert.equal(attributedWal(NaN, 200, 10), null);
});
test("E18: Debezium update records are classified as seat changes only when the revision is unchanged and a before image exists", () => {
  const rec = (op, before, after) => ({ json: { op, before, after, source: { ts_ms: 1 } } });
  const seat = rec("u", { revision: 1, seats_taken: 4 }, { revision: 1, seats_taken: 5 });
  const meta = rec("u", { revision: 1, seats_taken: 5 }, { revision: 2, seats_taken: 5 });
  const noBefore = rec("u", null, { revision: 1, seats_taken: 6 });
  const create = rec("c", null, { revision: 1, seats_taken: 0 });
  const c = classifySeatRecords([seat, seat, meta, noBefore, create, { json: null }]);
  assert.deepEqual(c, { updates: 4, withBefore: 3, revisionUnchanged: 2, seatsChanged: 2, creates: 1, others: 1 });
});

// ---------------------------------------------------------------- SQL templates and registry
test("pgx: the E15/E16/E18 statistics templates are read-only SELECTs over fixed names", () => {
  for (const n of ["cacheOutboxUnpublished", "cacheOutboxTable", "dbStats", "walStat", "tableOids"]) { const sql = buildSql(n); assert.match(sql, /^select /i, n); assert.ok(!/\b(insert|update|delete|drop|alter|create|truncate)\b/i.test(sql.replace(/'[^']*'/g, "''")), n); }
  for (const n of ["groupEventsMany", "regCountsMany", "outboxByGroupEvents", "cacheOutboxByEvents", "inboxRowsByEventIds"]) { const sql = buildSql(n, { ids: [ID] }); assert.match(sql, /^select /i, n); assert.ok(sql.includes(ID)); assert.throws(() => buildSql(n, { ids: ["1; drop table x"] })); assert.throws(() => buildSql(n, { ids: [] })); }
  assert.ok(QUERIES.inboxRowsByEventIds.db === "notification_db" && QUERIES.walStat.db === "activity_db");
});
test("registry: E15, E16 and E18 are implemented, streaming and fault-described, with the right titles", () => {
  for (const [id, key] of [["E15", "relay-vs-cdc"], ["E16", "sustained-throughput"], ["E18", "trigger-overhead"]]) {
    const d = describe(SCENARIOS[id]); assert.equal(d.key, key); assert.equal(d.implemented, true); assert.equal(d.notRunReason, null); assert.ok(d.streaming.length); assert.ok(d.params.length >= 4); assert.ok(d.invariants.length >= 6); assert.ok(d.limitations.length > 6);
  }
  assert.ok(!/kafka/i.test(describe(SCENARIOS.E16).title), "E16 is the throughput experiment, not an outage experiment");
  assert.match(describe(SCENARIOS.E15).faults[0].mechanism, /never kafka, postgres, redis/);
});

test("pgx: only connection-loss messages are retried (a SQL error is never repeated)", async () => {
  const { isConnectionLoss } = await import("../lib/events/pgx.js");
  for (const m of ["psql: WARNING:  terminating connection because of crash of another server process", "psql session ended", "psql: FATAL:  the database system is in recovery mode", "psql: FATAL:  the database system is not yet accepting connections", "connection to server was lost"]) assert.equal(isConnectionLoss(m), true, m);
  for (const m of ["psql: ERROR:  relation \"x\" does not exist", "psql query timed out", "pgx allowlist: slot not allowed", "", null]) assert.equal(isConnectionLoss(m), false, String(m));
});

test("pgx: the projection count is over distinct group events (no double counting across id chunks)", async () => {
  const { buildSql } = await import("../lib/events/pgx.js");
  const g = "0750a10f-a049-4b2d-9bd2-f59a5703b450";
  assert.match(buildSql("intentGroupEvents", { ids: [g] }), /^select distinct group_event_id from notification_intents/);
  assert.match(buildSql("projectionCountByGroups", { ids: [g, g] }), /^select count\(\*\) from registration_projection where group_event_id in \('0750a10f/);
  assert.throws(() => buildSql("projectionCountByGroups", { ids: [] }));
});

test("compare: nested measurements are flattened to scalar metrics for the comparison table, null stays null", async () => {
  const { flattenMetrics } = await import("../lib/events/compare.js");
  const f = flattenMetrics({ a: 1, b: { p50: 2, p95: null, n: 3 }, c: [1, null, 3], d: "x", e: { f: { g: 4 } }, h: null, i: true });
  assert.deepEqual(f, { a: 1, "b.p50": 2, "b.p95": null, "b.n": 3, c: "1, n/a, 3", d: "x", "e.f.g": 4, h: null, i: true });
  for (const v of Object.values(f)) assert.ok(v === null || typeof v !== "object");
});
