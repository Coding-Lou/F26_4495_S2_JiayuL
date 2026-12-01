// Pure logic of the cache lab: meter parsing, deltas, aggregation, median/range, computed improvements, the database
// cross-check rules and the surefire parser. Logic tests only: no experiment data, no network.
import test from "node:test";
import assert from "node:assert/strict";
import { parseMeterKey, parseMeters, sumMeters, diffMeters, aggregate, hitRatio, median, range, reductionPct, increasePct, dbEvidence, replicaUrls } from "../lib/cachelab.js";
import { parseSurefire } from "../scenarios/cache-a.js";
import { validateParams } from "../lib/params.js";
import { SCENARIOS } from "../scenarios/index.js";
import { renderReport } from "../lib/report.js";

const raw = (o) => parseMeters(o);

test("meter keys are split into name, tags and timer field", () => {
  assert.deepEqual(parseMeterKey("otc.cache.reads{application=a,resource=event_detail,source=l1}"), { name: "otc.cache.reads", tags: { application: "a", resource: "event_detail", source: "l1" }, field: null });
  assert.deepEqual(parseMeterKey("otc.cache.read.duration{source=l1}.count"), { name: "otc.cache.read.duration", tags: { source: "l1" }, field: ".count" });
  assert.deepEqual(parseMeterKey("otc.cache.lock.acquired"), { name: "otc.cache.lock.acquired", tags: {}, field: null });
});

test("sumMeters adds matching tags and keeps timer fields apart", () => {
  const m = raw({ "otc.cache.reads{resource=event_detail,source=l1}": 5, "otc.cache.reads{resource=event_detail,source=l2}": 2, "otc.cache.reads{resource=event_list,source=l1}": 100, "otc.cache.read.duration{source=l1}.count": 7 });
  assert.equal(sumMeters(m, "otc.cache.reads", { resource: "event_detail" }), 7);
  assert.equal(sumMeters(m, "otc.cache.reads", { source: "l1" }), 105);
  assert.equal(sumMeters(m, "otc.cache.read.duration", {}, ".count"), 7);
  assert.equal(sumMeters(m, "otc.cache.read.duration", {}), 0);
});

test("a run's figures are the difference of two snapshots; a counter created during the run counts from zero; gauges are dropped", () => {
  const before = raw({ "otc.cache.reads{resource=event_detail,source=l1}": 10, "otc.cache.rebuild.inflight": 3 });
  const after = raw({ "otc.cache.reads{resource=event_detail,source=l1}": 14, "otc.cache.reads{resource=event_detail,source=origin}": 2, "otc.cache.rebuild.inflight": 0 });
  const d = diffMeters(before, after);
  const a = aggregate(d);
  assert.equal(a.reads.l1, 4);
  assert.equal(a.reads.origin, 2);
  assert.equal(a.reads.total, 6);
  assert.equal(d.some((m) => m.name === "otc.cache.rebuild.inflight"), false);
});

test("two replicas' deltas sum; origin total adds metadata, seat count and revision loads", () => {
  const rep = (n) => diffMeters(raw({}), raw({ "otc.cache.origin.loads{resource=event_detail}": n, "otc.cache.origin.loads{resource=event_seats}": 2 * n, "otc.cache.origin.loads{resource=event_revision}": 1 }));
  const a = aggregate([...rep(1), ...rep(3)]);
  assert.equal(a.origin.detail, 4);
  assert.equal(a.origin.seats, 8);
  assert.equal(a.origin.total, 4 + 8 + 2);
});

test("fence rejections are separated by reason and lock ownership by where", () => {
  const a = aggregate(raw({ "otc.cache.fence.rejected{reason=stale_version}": 1, "otc.cache.fence.rejected{reason=not_owner}": 2, "otc.cache.lock.ownership.rejected{where=populate}": 2, "otc.cache.lock.ownership.rejected{where=release}": 1, "otc.cache.invalidation.failed{stage=dropped_by_lab}": 4 }));
  assert.equal(a.fence.rejectedStale, 1);
  assert.equal(a.fence.rejectedNotOwner, 2);
  assert.equal(a.fence.rejectedTotal, 3);
  assert.equal(a.lock.ownershipRejectedPopulate, 2);
  assert.equal(a.lock.ownershipRejectedRelease, 1);
  assert.equal(a.invalidation.droppedByLab, 4);
});

test("list-cache requests are not counted as event detail layers", () => {
  const a = aggregate(raw({ "otc.cache.requests{resource=event_list,layer=l1,outcome=hit}": 50, "otc.cache.requests{resource=event_detail,layer=l1,outcome=hit}": 3 }));
  assert.equal(a.layers.l1.hit, 3);
});

test("hit ratio is the share of reads that did not cause a metadata load, N/A without reads", () => {
  assert.equal(hitRatio(aggregate(raw({ "otc.cache.reads{resource=event_detail,source=l1}": 99, "otc.cache.reads{resource=event_detail,source=origin}": 1 }))), 99);
  assert.equal(hitRatio(aggregate(raw({}))), null);
});

test("median, range and the computed improvements never invent a baseline", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
  assert.equal(median([]), null);
  assert.deepEqual(range([5, 1, 9]), { min: 1, max: 9 });
  assert.equal(reductionPct(200, 1), 99.5);
  assert.equal(reductionPct(0, 1), null);
  assert.equal(reductionPct(null, 1), null);
  assert.equal(increasePct(100, 150), 50);
  assert.equal(increasePct(0, 5), null);
});

test("database cross-check: resolvable counts are compared with the measured background, tiny counts are NOT RUN", () => {
  assert.equal(dbEvidence(26, 2, { windowSec: 24, bgRate: 0.6 }).result, "NOT RUN");
  assert.equal(dbEvidence(214, 200, { windowSec: 24, bgRate: 0.6 }).result, "PASS");
  assert.equal(dbEvidence(700, 200, { windowSec: 24, bgRate: 0.6 }).result, "INCONCLUSIVE");
  assert.equal(dbEvidence(null, 200, { windowSec: 24, bgRate: 0.6 }).result, "INCONCLUSIVE");
  assert.equal(dbEvidence(214, 200, { windowSec: 24, bgRate: null }).result, "INCONCLUSIVE");
});

test("replica urls follow the published loopback range", () => {
  assert.deepEqual(replicaUrls({ activityBase: "http://127.0.0.1:8084" }), [{ name: "replica-1", url: "http://127.0.0.1:8084" }, { name: "replica-2", url: "http://127.0.0.1:8085" }]);
});

test("the surefire parser reads passes, failures and errors", () => {
  const xml = `<testsuite><testcase name="a" classname="x" time="0.1"/><testcase name="b" classname="x"><failure message="m"/></testcase><testcase name="c"><error/></testcase><testcase name="d"><skipped/></testcase></testsuite>`;
  assert.deepEqual(parseSurefire(xml), [{ name: "a", result: "PASS" }, { name: "b", result: "FAIL" }, { name: "c", result: "FAIL" }, { name: "d", result: "SKIPPED" }]);
});

test("every cache scenario declares bounded parameters, invariants and sources", () => {
  for (const [id, s] of Object.entries(SCENARIOS).filter(([k]) => k.startsWith("C"))) {
    assert.equal(s.kind, "cache", id);
    assert.ok(s.invariants.length >= 4, `${id} invariants`);
    assert.ok(s.sourceFiles.length > 0 && s.limitations.length > 0, id);
    for (const p of s.params) assert.ok(p.type !== "number" || (p.min !== undefined && p.max !== undefined), `${id}.${p.name}`);
    const v = validateParams(s, {});
    assert.equal(v.ok, true, `${id} defaults: ${v.errors}`);
  }
});

test("C04 parameters outside the declared bounds and unknown parameters are refused", () => {
  assert.equal(validateParams(SCENARIOS.C04, { readers: 5000 }).ok, false);
  assert.equal(validateParams(SCENARIOS.C04, { variants: "everything" }).ok, false);
  assert.equal(validateParams(SCENARIOS.C04, { sql: "x" }).ok, false);
  assert.equal(validateParams(SCENARIOS.C04, { readers: 500, instances: 2, variants: "full" }).ok, true);
  assert.equal(validateParams(SCENARIOS.C09, { repeats: 2 }).ok, false);
});

test("the offline report of a cache result is static, escaped and keeps the recorded banner", () => {
  const html = renderReport({ runId: "r1", scenario: { id: "C99", title: "<b>x</b>" }, startedAt: "t", endedAt: "t", durationMs: 1000, status: "PASS", summary: "s", kpis: { totalReads: 5 }, config: {}, limitations: ["<script>alert(1)</script>"], invariants: [{ id: "A", name: "n", expected: "e", observed: "o", result: "PASS", source: "src", at: "t" }],
    cache: { phases: [], replicas: [], timeline: [{ at: "2026", label: "<i>x</i>" }], headline: null }, git: {}, environment: {} });
  assert.match(html, /RECORDED TEST RUN/);
  assert.equal(html.includes("<script>"), false);
  assert.equal(html.includes("<b>x</b>"), false);
  assert.match(html, /&lt;script&gt;/);
});
