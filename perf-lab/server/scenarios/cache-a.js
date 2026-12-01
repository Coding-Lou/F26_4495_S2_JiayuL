// C01-C06: cold and warm reads, request scope, stampede, multi-instance single-flight, the stale rebuild race.
import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import os from "node:os";
import { num } from "../lib/params.js";
import { exec, sleep } from "../lib/env.js";
import { sameBody, reductionPct } from "../lib/cachelab.js";
import { Blocked } from "./common.js";
import { I, SRC, verdict, meta, dbInvariant, bodyOk, awaitState, joinOnce, CACHE_FILES, CACHE_LIMITATIONS, TESTS } from "./cache-common.js";

const sel = (name, label, def, options, extra = {}) => ({ name, label, type: "select", default: def, options, ...extra });
const common = { kind: "cache", group: "cache" };

// ------------------------------------------------------------------------------------------------ C01
export const C01 = {
  ...common, dbEvidence: true, id: "C01", key: "cold-cache", title: "Cold cache", dashboard: "performance", needReplicas: 1,
  summary: "The first read of an event whose entries do not exist in any layer. Every layer must miss, PostgreSQL must be loaded exactly once, and the loaded version must be what all layers then hold.",
  concepts: ["cache-aside", "four-layer miss path", "version-fenced population", "PostgreSQL origin load"],
  params: [num("events", "Event keys", 1, 1, 10, { unit: "events", presets: [1, 5, 10] })],
  presetSets: [{ label: "1 event", params: { events: 1 } }, { label: "10 events", params: { events: 10 } }],
  invariants: meta([
    ["COLD_MISS_EVERY_LAYER", "L0, L1 and L2 all missed", "one miss per layer per read, no hit"],
    ["ONE_ORIGIN_LOAD_PER_EVENT", "PostgreSQL loaded once per event", "metadata origin loads = number of events"],
    ["POPULATED_WITH_DB_REVISION", "Every layer holds the database revision", "L1 revision = L2 revision = fence = PostgreSQL revision"],
    ["POPULATION_ACCEPTED", "The fenced population was accepted", "fence accepted = events, rejected = 0"],
    ["RESPONSE_CORRECT", "The response is the event", "HTTP 200, same id, status OPEN"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l1, CACHE_FILES.l2, CACHE_FILES.origin, CACHE_FILES.populate],
  tests: [`${TESTS}/EventDetailCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "The cold read includes one HTTP request through the replica's own port (not the edge), so its latency is the rebuild plus the request, not a browser-visible time."],
  async prepare(ctx) {
    ctx.cr.extra.c01 = [];
    for (let i = 0; i < ctx.params.events; i++) {
      ctx.progress("PREPARING TEST DATA", i, ctx.params.events, "Creating events and clearing only their read-cache entries");
      await ctx.cacheEvent(`C01 cold ${i + 1}`);
    }
  },
  async run(ctx) {
    const cl = ctx.cl, r1 = cl.replicas[0];
    const cold = [], states = [];
    const { ph } = await ctx.measure(`cold reads (${ctx.events.length})`, { strategy: "FULL" }, async () => {
      const t0 = performance.now(), results = [];
      for (const ev of ctx.events) { const res = await cl.read(r1, ev.id); results.push(res); cold.push(res); }
      // The layers are inspected right away: L1 entries live 15 s and the database statistics need longer to settle.
      for (const ev of ctx.events) states.push(await cl.state(r1, ev.id));
      return { results, stats: null, wallMs: performance.now() - t0 };
    });
    ctx.cr.headline = ph;
    ctx.cr.extra.c01 = [];
    for (let i = 0; i < ctx.events.length; i++) {
      const ev = ctx.events[i];
      const db = await ctx.deps.pg.eventRevision(ev.id);
      const warm = await cl.read(r1, ev.id);
      ctx.cr.extra.c01.push({ event: ev.id, coldMs: cold[i].ms, warmMs: warm.ms, l1: states[i]?.l1, l2: states[i]?.l2, dbRevision: db?.revision ?? null, status: cold[i].status });
    }
    ctx.tl(`first read of ${ctx.events.length} event(s) completed; layers inspected`);
  },
  invariantsFor(ctx) {
    const ph = ctx.cr.phases[0], d = ph?.delta, n = ctx.events.length, rows = ctx.cr.extra.c01 ?? [];
    if (!d) return [I("COLD_MISS_EVERY_LAYER", "Cold read measured", "a measured phase", "no phase was recorded", "INCONCLUSIVE", SRC.counters)];
    const reads = ph.client?.requests ?? 0;
    return [
      I("COLD_MISS_EVERY_LAYER", "L0, L1 and L2 all missed", `${n} miss per layer, 0 hits`, `L0 miss ${d.layers.l0.miss}/hit ${d.layers.l0.hit}; L1 miss ${d.layers.l1.miss}/hit ${d.layers.l1.hit}; L2 miss ${d.layers.l2.miss}/hit ${d.layers.l2.hit}`,
        verdict(d.layers.l0.miss === n && d.layers.l1.miss === n && d.layers.l2.miss === n && d.layers.l0.hit + d.layers.l1.hit + d.layers.l2.hit === 0), SRC.counters),
      I("ONE_ORIGIN_LOAD_PER_EVENT", "PostgreSQL loaded once per event", `${n} metadata load(s)`, `metadata ${d.origin.detail}, seat count ${d.origin.seats}, revision ${d.origin.revision} (${reads} read(s) sent)`, verdict(d.origin.detail === n), SRC.counters),
      I("POPULATED_WITH_DB_REVISION", "Every layer holds the database revision", "L1 revision = L2 revision = fence = PostgreSQL revision (1)",
        rows.map((r) => `L1 ${r.l1?.revision ?? "none"} / L2 ${r.l2?.dataRevision ?? "none"} / fence ${r.l2?.fence ?? "none"} / PG ${r.dbRevision ?? "?"}`).slice(0, 3).join("; ") + (rows.length > 3 ? `; ... (${rows.length})` : ""),
        verdict(rows.length === n && rows.every((r) => r.l1?.revision === r.dbRevision && r.l2?.dataRevision === r.dbRevision && r.l2?.fence === r.dbRevision), rows.length !== n), SRC.state),
      I("POPULATION_ACCEPTED", "The fenced population was accepted", `accepted ${n}, rejected 0`, `accepted ${d.fence.accepted}, rejected ${d.fence.rejectedTotal}, fence recovery ${d.fence.recovery}`, verdict(d.fence.accepted === n && d.fence.rejectedTotal === 0), SRC.counters),
      I("RESPONSE_CORRECT", "The response is the event", "HTTP 200 with the event id and status OPEN", `${(ph.client?.byStatus && JSON.stringify(ph.client.byStatus)) ?? "N/A"}; cold ${rows.map((r) => `${r.coldMs} ms`).slice(0, 3).join(", ")} vs warm ${rows.map((r) => `${r.warmMs} ms`).slice(0, 3).join(", ")}`,
        verdict(rows.length === n && rows.every((r) => r.status === 200)), SRC.http),
      dbInvariant([ph]),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C02
export const C02 = {
  ...common, dbEvidence: true, id: "C02", key: "warm-cache", title: "Warm cache", dashboard: "performance", needReplicas: 1,
  summary: "Repeated reads of events that every layer already holds. No metadata may be loaded from PostgreSQL; the reads are answered by Caffeine and return the same payload.",
  concepts: ["L1 Caffeine hit", "read throughput", "latency percentiles", "seat count TTL"],
  params: [
    num("reads", "Reads", 3000, 100, 20000, { unit: "reads", presets: [1000, 3000, 10000] }),
    num("readers", "Concurrent readers", 50, 1, 200, { unit: "readers" }),
    num("events", "Event keys", 1, 1, 10, { unit: "events" }),
    num("instances", "Replicas read", 1, 1, 2, { unit: "replicas", description: "2 sends the reads alternately to both replicas (each warmed first)" }),
  ],
  presetSets: [{ label: "3000 reads, 50 readers, 1 replica", params: { reads: 3000, readers: 50, events: 1, instances: 1 } }, { label: "10000 reads, both replicas", params: { reads: 10000, readers: 100, events: 3, instances: 2 } }],
  invariants: meta([
    ["WARM_NO_METADATA_LOAD", "No metadata load from PostgreSQL", "metadata origin loads = 0"],
    ["WARM_SERVED_BY_CACHE", "Every read was served by a cache layer", "L1 + L2 + coalesced reads = successful reads"],
    ["PAYLOAD_IDENTICAL", "Every response carries the expected payload", "all bodies identical per event"],
    ["SEAT_LOADS_BOUNDED", "Seat count loads are bounded by its 1 s TTL", "seat loads <= (seconds + 2) x targets"],
    ["NO_ERRORS", "No infrastructure errors", "0 responses of 5xx, timeouts or connection errors"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l1, `${"Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache"}/SeatCountCache.java`],
  tests: [`${TESTS}/CaffeineEventCacheTests.java`, `${TESTS}/EventDetailCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "registeredCount is cached separately for 1 s and is read from PostgreSQL about once per second per event and replica; those seat loads are counted apart from the metadata loads."],
  async prepare(ctx) {
    ctx.cr.extra.c02 = { targets: [] };
    for (let i = 0; i < ctx.params.events; i++) await ctx.cacheEvent(`C02 warm ${i + 1}`);
  },
  async warmup(ctx) {
    const reps = ctx.params.instances === 2 ? ctx.cl.active() : [ctx.cl.replicas[0]];
    for (const ev of ctx.events) for (const r of reps) await ctx.cl.read(r, ev.id);
    ctx.tl(`warmed ${ctx.events.length} event(s) on ${reps.length} replica(s)`);
  },
  async run(ctx) {
    const cl = ctx.cl, reps = ctx.params.instances === 2 ? cl.active() : [cl.replicas[0]];
    const targets = [];
    for (const ev of ctx.events) for (const r of reps) targets.push({ replica: r, id: ev.id });
    ctx.cr.extra.c02.targetCount = targets.length;
    const { ph, out } = await ctx.measure(`${ctx.params.reads} warm reads`, { strategy: "FULL", readers: ctx.params.readers }, () => cl.pool(targets, ctx.params.reads, ctx.params.readers));
    ctx.cr.headline = ph;
    ctx.cr.extra.c02.bodies = ctx.events.map((ev) => sameBody(out.results.filter((r) => r.json?.id === ev.id)));
  },
  invariantsFor(ctx) {
    const ph = ctx.cr.phases[0]; if (!ph) return [I("WARM_NO_METADATA_LOAD", "Warm reads measured", "a measured phase", "no phase", "INCONCLUSIVE", SRC.counters)];
    const d = ph.delta, ok200 = ph.client.byStatus["200"] ?? 0, wallS = ph.client.wallMs / 1000, tg = ctx.cr.extra.c02.targetCount;
    const served = d.reads.l1 + d.reads.l2 + d.reads.coalesced;
    const bodies = ctx.cr.extra.c02.bodies ?? [];
    const maxSeats = Math.ceil(wallS + 2) * tg;
    return [
      I("WARM_NO_METADATA_LOAD", "No metadata load from PostgreSQL", "0 metadata origin loads", `${d.origin.detail} metadata loads for ${ph.client.requests} reads in ${wallS.toFixed(1)} s`, verdict(d.origin.detail === 0), SRC.counters),
      I("WARM_SERVED_BY_CACHE", "Every read was served by a cache layer", `L1 + L2 + coalesced = ${ok200} successful reads`, `L1 ${d.reads.l1}, L2 ${d.reads.l2}, coalesced ${d.reads.coalesced}, origin ${d.reads.origin}`, verdict(served === ok200 && d.reads.origin === 0), SRC.counters),
      I("PAYLOAD_IDENTICAL", "Every response carries the expected payload", "all bodies of one event identical", bodies.map((b) => `${b.n} bodies ${b.identical ? "identical" : "DIFFER"}`).join("; "), verdict(bodies.length > 0 && bodies.every((b) => b.n > 0 && b.identical), bodies.length === 0), SRC.http),
      I("SEAT_LOADS_BOUNDED", "Seat count loads are bounded by its 1 s TTL", `<= ${maxSeats}`, `${d.origin.seats} seat loads`, verdict(d.origin.seats <= maxSeats), SRC.counters),
      I("NO_ERRORS", "No infrastructure errors", "0", `${ph.client.infrastructureErrors} of ${ph.client.requests}`, verdict(ph.client.infrastructureErrors === 0), SRC.http),
      dbInvariant([ph]),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C03
function findMaven() {
  const wrapper = join(os.homedir(), ".m2/wrapper/dists");
  try {
    for (const d of readdirSync(wrapper)) for (const h of readdirSync(join(wrapper, d))) { const p = join(wrapper, d, h, "bin/mvn"); if (existsSync(p)) return p; }
  } catch { /* none */ }
  return null;
}
export function parseSurefire(xml) {
  const cases = [];
  for (const m of xml.matchAll(/<testcase\s+name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const body = m[2] ?? "";
    cases.push({ name: m[1], result: /<(failure|error)\b/.test(body) ? "FAIL" : /<skipped\b/.test(body) ? "SKIPPED" : "PASS" });
  }
  return cases;
}
export const C03 = {
  ...common, id: "C03", key: "request-scope", title: "Request scope (L0)", dashboard: "performance", needReplicas: 0,
  summary: "L0 memoizes one resource read for the duration of ONE HTTP request. No production endpoint reads the same resource twice in a request, so this experiment runs the focused unit-test class and reports the real outcome of each test.",
  concepts: ["request-scoped memoization", "no ThreadLocal leak", "error and absent-result handling"],
  params: [],
  presetSets: [],
  invariants: meta([
    ["L0_DEDUP_WITHIN_REQUEST", "Two reads of one key in one request load once", "one downstream lookup"],
    ["L0_NO_LEAK_ACROSS_REQUESTS", "Request-local state does not leak across requests or users", "a second request or another user loads again"],
    ["L0_ERRORS_NOT_POISONING", "Errors do not poison the request or later ones", "an exception is not remembered"],
    ["L0_RELEASED", "Request-local state is released when the request completes", "map cleared by the completion callback"],
    ["L0_BOUNDED", "State per request is bounded", "at most 64 entries"],
  ]),
  sourceFiles: [CACHE_FILES.l0],
  tests: [`${TESTS}/RequestScopedCacheTests.java`],
  limitations: [...CACHE_LIMITATIONS.slice(0, 1), "FOCUSED TEST, NOT A PRODUCTION PATH: no production endpoint reads the same resource twice inside one request, so L0 is demonstrated by its unit tests (Spring's request attributes, MockHttpServletRequest). This scenario only runs the fixed command `mvn -o -pl activity-service test -Dtest=RequestScopedCacheTests` and parses the surefire XML; it measures nothing on the running stack."],
  async prepare(ctx) {
    ctx.cr.extra.maven = findMaven();
    if (!ctx.cr.extra.maven) throw new Blocked("Maven was not found under ~/.m2/wrapper/dists/*/*/bin/mvn; the focused test cannot be run (install Maven or run the Maven wrapper once).");
  },
  async run(ctx) {
    const root = join(ctx.cfg.root, "Project/Backend");
    const started = Date.now() - 1000;
    ctx.tl("running the focused test class (fixed command, offline Maven)");
    const r = await exec(ctx.cr.extra.maven, ["-o", "-B", "-pl", "activity-service", "test", "-Dtest=RequestScopedCacheTests"], { cwd: root, timeoutMs: 280_000, signal: ctx.signal });
    const report = join(root, "activity-service/target/surefire-reports/TEST-com.jay.outdoor.activity.readcache.RequestScopedCacheTests.xml");
    const fresh = existsSync(report) && statSync(report).mtimeMs >= started;
    ctx.cr.extra.c03 = { exit: r.code, timedOut: r.timedOut, reportFresh: fresh, cases: fresh ? parseSurefire(readFileSync(report, "utf8")) : [], tail: (r.stdout + r.stderr).split("\n").filter((l) => /Tests run:|BUILD|ERROR/.test(l)).slice(-4).join(" | ").slice(0, 300) };
    ctx.tl(`maven exit ${r.code}; ${ctx.cr.extra.c03.cases.length} test case(s) parsed`);
    ctx.cr.summary = `${ctx.cr.extra.c03.cases.filter((c) => c.result === "PASS").length}/${ctx.cr.extra.c03.cases.length} focused tests passed (not a production path)`;
  },
  invariantsFor(ctx) {
    const c = ctx.cr.extra.c03; const cases = c?.cases ?? [];
    const byName = (n) => cases.find((x) => x.name === n);
    const all = (names) => names.map(byName);
    const res = (names, id, name, expected) => {
      const found = all(names);
      const unknown = found.some((x) => !x);
      return I(id, name, expected, found.map((x, i) => `${names[i]}: ${x ? x.result : "not found"}`).join("; "), verdict(found.every((x) => x?.result === "PASS"), unknown), SRC.test);
    };
    if (!c || !c.reportFresh) return [I("L0_DEDUP_WITHIN_REQUEST", "The focused test ran", "a fresh surefire report", `no report was produced (exit ${c?.exit}; ${c?.tail ?? ""})`, "INCONCLUSIVE", SRC.test)];
    return [
      res(["twoReadsOfOneKeyInOneRequestRunTheLoaderOnce", "differentKeysAreIndependent"], "L0_DEDUP_WITHIN_REQUEST", "Two reads of one key in one request load once", "one downstream lookup; other keys independent"),
      res(["differentRequestsNeverShareState", "oneUsersRequestLocalValueIsNeverSeenByAnotherUser", "outsideARequestThereIsNoMemoization"], "L0_NO_LEAK_ACROSS_REQUESTS", "Request-local state does not leak across requests or users", "a second request or another user loads again"),
      res(["anErrorIsPropagatedAndDoesNotPoisonTheRestOfTheRequest", "anAbsentResultIsRemembered"], "L0_ERRORS_NOT_POISONING", "Errors do not poison the request or later ones", "an exception is not remembered; an absent result is"),
      res(["stateIsReleasedWhenTheRequestCompletes"], "L0_RELEASED", "Request-local state is released when the request completes", "map cleared by the completion callback"),
      res(["theNumberOfEntriesPerRequestIsBounded"], "L0_BOUNDED", "State per request is bounded", "at most 64 entries"),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C04
const VARIANTS = [
  { key: "uncached", label: "A. Uncached baseline", strategy: "UNCACHED", note: "every read loads PostgreSQL (metadata and seat count)" },
  { key: "uncoalesced", label: "B1. Caches, no coalescing", strategy: "UNCOALESCED", note: "L1/L2 on, no single-flight: the thundering herd" },
  { key: "local", label: "B2. Local single-flight only", strategy: "LOCAL_SINGLE_FLIGHT", note: "one leader per JVM, no distributed lock" },
  { key: "full", label: "C. Full (local + distributed single-flight)", strategy: "FULL", note: "production behaviour" },
];
export const C04 = {
  ...common, dbEvidence: true, id: "C04", key: "cache-stampede", title: "Cache stampede", dashboard: "performance", needReplicas: 1,
  summary: "N readers hit ONE cold key at the same instant. Four configurations on equivalent events are compared: no cache, caches without coalescing, local single-flight, and the full path. The number of PostgreSQL loads is counted by the application and by the database.",
  concepts: ["cache stampede", "local single-flight", "distributed single-flight (Redis lock)", "thundering herd", "bulkhead"],
  warnLargeAt: { readers: 200 },
  params: [
    num("readers", "Concurrent readers", 200, 10, 500, { unit: "readers", presets: [50, 100, 200, 500] }),
    num("instances", "Replicas used", 1, 1, 2, { unit: "replicas", description: "2 splits the readers evenly over both replicas" }),
    sel("variants", "Configurations", "all", ["all", "full", "full+uncoalesced", "uncached"], { description: "'all' compares the four configurations" }),
  ],
  presetSets: [50, 100, 200, 500].map((n) => ({ label: `${n} readers`, params: { readers: n, instances: 1, variants: "all" } })),
  invariants: meta([
    ["FULL_ONE_ORIGIN_LOAD", "Full path: one authoritative rebuild", "metadata origin loads = 1"],
    ["FULL_ALL_ANSWERED_CORRECTLY", "Full path: every reader got the event", "all responses 200, one identical body"],
    ["FULL_NO_ERRORS", "Full path: no infrastructure errors", "0"],
    ["LOCAL_BOUNDED", "Local single-flight: at most one load per replica", "metadata origin loads <= replicas used"],
    ["UNCACHED_LOADS_EVERY_READ", "Baseline: every read loads PostgreSQL", "metadata loads = successful reads"],
    ["UNCOALESCED_EXCEEDS_FULL", "Without coalescing PostgreSQL is hit more often", "loads(B1) > loads(C)"],
    ["REAL_CONCURRENCY", "The burst really was concurrent", "requests in flight at once ~ readers"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.singleFlight, CACHE_FILES.l2, CACHE_FILES.populate, CACHE_FILES.origin],
  tests: [`${TESTS}/LocalSingleFlightTests.java`, `${TESTS}/EventDetailCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "The baselines are reached through lab-only strategy switches (CacheLabControls) that exist only while the lab overlay is active; they are not available in a normal run.", "'Readers' are requests released in one tight loop after their sockets are connected; peak in-flight is the client's view, the server may serialise some of them.", "In the uncached configuration every read also loads the seat count, so its database work is about twice its metadata loads."],
  async prepare(ctx) {
    ctx.cr.extra.c04 = { variants: [] };
    ctx.vlist = ctx.params.variants === "all" ? VARIANTS : ctx.params.variants === "full" ? VARIANTS.filter((v) => v.key === "full") : ctx.params.variants === "uncached" ? VARIANTS.filter((v) => v.key === "uncached") : VARIANTS.filter((v) => ["uncoalesced", "full"].includes(v.key));
  },
  async run(ctx) {
    const cl = ctx.cl, reps = ctx.params.instances === 2 ? cl.active() : [cl.replicas[0]];
    ctx.cr.comparison = [];
    for (const v of ctx.vlist) {
      if (ctx.stopped) break;
      ctx.progress("RUNNING", ctx.cr.comparison.length, ctx.vlist.length, `${v.label}: ${ctx.params.readers} readers`);
      await cl.strategyAll("FULL");
      const ev = await ctx.cacheEvent(`C04 ${v.key} ${ctx.params.readers}`);
      await cl.strategyAll(v.strategy);
      const specs = Array.from({ length: ctx.params.readers }, (_, i) => ({ replica: reps[i % reps.length], id: ev.id }));
      const { ph, out } = await ctx.measure(`${v.label} · ${ctx.params.readers} readers`, { variant: v.key, strategy: v.strategy, readers: ctx.params.readers, event: ev.id }, () => cl.burst(specs));
      ph.burstSpreadMs = out.spreadMs;
      const body = sameBody(out.results);
      await cl.strategyAll("FULL");
      const d = ph.delta, c = ph.client;
      ctx.cr.comparison.push({ variant: v.key, label: v.label, strategy: v.strategy, note: v.note, readers: ctx.params.readers, replicas: reps.length,
        originDetail: d.origin.detail, originSeats: d.origin.seats, originTotal: d.origin.total, dbScans: ph.dbScans, leaders: d.singleFlight.localLeaders + d.singleFlight.distributedLeaders, coalesced: d.reads.coalesced,
        lockAcquired: d.lock.acquired, lockContention: d.lock.contention, p50: c.latencyMs?.p50 ?? null, p95: c.latencyMs?.p95 ?? null, p99: c.latencyMs?.p99 ?? null, throughputRps: c.throughputRps,
        ok200: c.byStatus["200"] ?? 0, errors: c.infrastructureErrors, byStatus: c.byStatus, identical: body.identical && body.n === (c.byStatus["200"] ?? 0), peakInFlight: c.peakInFlight, spreadMs: out.spreadMs, bulkheadRejected: d.fallback.rejected });
      ctx.tl(`${v.label}: ${d.origin.detail} metadata load(s) for ${ctx.params.readers} readers`);
    }
    ctx.cr.headline = ctx.cr.phases.find((p) => p.variant === "full") ?? ctx.cr.phases[ctx.cr.phases.length - 1];
    const get = (k) => ctx.cr.comparison.find((x) => x.variant === k);
    const A = get("uncached"), B = get("uncoalesced"), Cc = get("full");
    ctx.cr.extra.improvements = {
      fullVsUncachedOriginLoadsPct: A && Cc ? reductionPct(A.originDetail, Cc.originDetail) : null,
      fullVsUncoalescedOriginLoadsPct: B && Cc ? reductionPct(B.originDetail, Cc.originDetail) : null,
      fullVsUncachedP95Pct: A && Cc ? reductionPct(A.p95, Cc.p95) : null,
      fullVsUncoalescedP95Pct: B && Cc ? reductionPct(B.p95, Cc.p95) : null,
    };
    if (Cc && Cc.originDetail !== 1) {
      const ph = ctx.cr.phases.find((p) => p.variant === "full");
      ctx.cr.notes.push(`FULL path produced ${Cc.originDetail} metadata loads (expected 1). Per replica: ${JSON.stringify(Object.fromEntries(Object.entries(ph.perReplica).map(([n, a]) => [n, { origin: a.origin.detail, leaders: a.singleFlight.localLeaders, lockAcquired: a.lock.acquired, lockContention: a.lock.contention, l2hits: a.reads.l2, coalesced: a.reads.coalesced }])))}`);
    }
  },
  invariantsFor(ctx) {
    const cmp = ctx.cr.comparison ?? [], g = (k) => cmp.find((x) => x.variant === k);
    const out = [];
    const F = g("full"), L = g("local"), A = g("uncached"), B = g("uncoalesced");
    if (F) {
      out.push(I("FULL_ONE_ORIGIN_LOAD", "Full path: one authoritative rebuild", "metadata origin loads = 1", `${F.originDetail} metadata load(s) for ${F.readers} readers on ${F.replicas} replica(s); leaders ${F.leaders}, coalesced ${F.coalesced}, lock acquired ${F.lockAcquired}, contention ${F.lockContention}`, verdict(F.originDetail === 1), SRC.counters));
      out.push(I("FULL_ALL_ANSWERED_CORRECTLY", "Full path: every reader got the event", "all 200, one identical body", `${F.ok200}/${F.readers} answered 200; bodies ${F.identical ? "identical" : "differ"}`, verdict(F.ok200 === F.readers && F.identical), SRC.http));
      out.push(I("FULL_NO_ERRORS", "Full path: no infrastructure errors", "0", `${F.errors}`, verdict(F.errors === 0), SRC.http));
    }
    if (L) out.push(I("LOCAL_BOUNDED", "Local single-flight: at most one load per replica", `<= ${L.replicas}`, `${L.originDetail} load(s), ${L.leaders} leader(s)`, verdict(L.originDetail <= L.replicas), SRC.counters));
    if (A) out.push(I("UNCACHED_LOADS_EVERY_READ", "Baseline: every read loads PostgreSQL", `${A.ok200} metadata loads`, `${A.originDetail} metadata loads, ${A.originSeats} seat loads`, verdict(A.originDetail >= A.ok200 && A.originDetail <= A.readers), SRC.counters));
    if (B && F) out.push(I("UNCOALESCED_EXCEEDS_FULL", "Without coalescing PostgreSQL is hit more often", "loads(B1) > loads(C)", `B1 ${B.originDetail} vs C ${F.originDetail}`, verdict(B.originDetail > F.originDetail), SRC.counters));
    if (cmp.length) out.push(I("REAL_CONCURRENCY", "The burst really was concurrent", "peak in flight ~ readers", cmp.map((x) => `${x.variant}: peak ${x.peakInFlight}/${x.readers}, send spread ${x.spreadMs} ms`).join("; "), verdict(cmp.every((x) => x.peakInFlight >= x.readers * 0.9), cmp.some((x) => x.peakInFlight == null)), SRC.http));
    out.push(dbInvariant(ctx.cr.phases));
    return out;
  },
};

// ------------------------------------------------------------------------------------------------ C05
export const C05 = {
  ...common, dbEvidence: true, id: "C05", key: "multi-instance", title: "Multi-instance single-flight", dashboard: "reliability", needReplicas: 2,
  summary: "Two activity-service replicas share PostgreSQL and Redis but keep independent Caffeine caches. A burst of readers is spread over BOTH replicas; the Redis lock must coordinate them so the origin is loaded once.",
  concepts: ["distributed single-flight", "Redis SET NX PX lock with an ownership token", "double-check after locking", "independent L1, shared L2"],
  params: [
    num("readers", "Concurrent readers", 200, 10, 500, { unit: "readers", presets: [50, 200, 500] }),
    num("events", "Event keys", 1, 1, 3, { unit: "events" }),
  ],
  presetSets: [{ label: "200 readers, 1 event", params: { readers: 200, events: 1 } }, { label: "200 readers, 3 events", params: { readers: 200, events: 3 } }],
  invariants: meta([
    ["BOTH_REPLICAS_SERVED", "Requests reached both replicas", "each replica served reads; the sum equals the readers"],
    ["ONE_ORIGIN_LOAD_ACROSS_REPLICAS", "One metadata load per event across both replicas", "total metadata loads = events"],
    ["L1_INDEPENDENT_L2_SHARED", "L1 is per replica, L2 is shared", "two instance ids, both L1 hold revision 1, one L2 entry"],
    ["ALL_ANSWERED_CORRECTLY", "Every reader got the event", "all 200, identical bodies per event"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l2, CACHE_FILES.populate, CACHE_FILES.unlock],
  tests: [`${TESTS}/RedisReadCacheIntegrationTests.java`, `${TESTS}/EventDetailCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "Both replicas run on the same host and read the same Docker network; the lock latency is therefore a best case. Requests go to each replica's loopback port, not through the edge, to control the split exactly.", "Duplicate origin reads are possible under failure (lease expiry, Redis errors); this healthy-system run does not exercise them (see C10)."],
  async prepare(ctx) { for (let i = 0; i < ctx.params.events; i++) await ctx.cacheEvent(`C05 multi-instance ${i + 1}`); },
  async run(ctx) {
    const cl = ctx.cl, reps = cl.active();
    await cl.strategyAll("FULL");
    ctx.cr.extra.c05 = [];
    for (let k = 0; k < ctx.events.length; k++) {
      const ev = ctx.events[k];
      const specs = Array.from({ length: ctx.params.readers }, (_, i) => ({ replica: reps[i % reps.length], id: ev.id }));
      let states = [];
      const { ph, out } = await ctx.measure(`event ${k + 1}: ${ctx.params.readers} readers over ${reps.length} replicas`, { event: ev.id, readers: ctx.params.readers }, async () => {
        const o = await cl.burst(specs);
        states = await Promise.all(reps.map((r) => cl.state(r, ev.id)));   // inside the window: L1 entries live 15 s
        return o;
      });
      ph.burstSpreadMs = out.spreadMs;
      ctx.cr.extra.c05.push({ event: ev.id, ph: ph.label, states: states.map((s, i) => ({ replica: reps[i].name, instance: s?.instance, l1Revision: s?.l1?.revision ?? null, l2Revision: s?.l2?.dataRevision ?? null })), bodies: sameBody(out.results), ok200: out.results.filter((r) => r.status === 200).length, perReplicaReads: Object.fromEntries(Object.entries(ph.perReplica).map(([n, a]) => [n, a.reads.total])) });
    }
    ctx.cr.headline = ctx.cr.phases[0];
    ctx.tl(`bursts completed on ${reps.length} replicas`);
  },
  invariantsFor(ctx) {
    const rows = ctx.cr.extra.c05 ?? [], ph = ctx.cr.phases;
    if (!rows.length) return [I("BOTH_REPLICAS_SERVED", "Burst measured", "a measured phase", "none", "INCONCLUSIVE", SRC.counters)];
    const names = Object.keys(ph[0].perReplica);
    const perRep = Object.fromEntries(names.map((n) => [n, ph.reduce((s, p) => s + p.perReplica[n].reads.total, 0)]));
    const totalReads = Object.values(perRep).reduce((a, b) => a + b, 0), sent = ctx.params.readers * rows.length;
    const originTotal = ph.reduce((s, p) => s + p.delta.origin.detail, 0);
    const lockInfo = ph.map((p) => `acquired ${p.delta.lock.acquired}, contention ${p.delta.lock.contention}`).join("; ");
    const inst = new Set(rows.flatMap((r) => r.states.map((s) => s.instance)));
    return [
      I("BOTH_REPLICAS_SERVED", "Requests reached both replicas", `every replica served reads; sum = ${sent}`, `${Object.entries(perRep).map(([n, v]) => `${n} ${v}`).join(", ")} (sum ${totalReads})`, verdict(names.length >= 2 && Object.values(perRep).every((v) => v > 0) && totalReads === sent), SRC.counters),
      I("ONE_ORIGIN_LOAD_ACROSS_REPLICAS", "One metadata load per event across both replicas", `${rows.length}`, `${originTotal} metadata load(s) (${ph.map((p) => Object.entries(p.perReplica).map(([n, a]) => `${n}: ${a.origin.detail}`).join(", ")).join(" | ")}); ${lockInfo}`, verdict(originTotal === rows.length), SRC.counters),
      I("L1_INDEPENDENT_L2_SHARED", "L1 is per replica, L2 is shared", "2 instance ids; L1 and L2 revision 1 on both", rows.map((r) => r.states.map((s) => `${s.replica}(${(s.instance ?? "?").slice(0, 6)}) L1 ${s.l1Revision} L2 ${s.l2Revision}`).join(" / ")).join(" | "), verdict(inst.size >= 2 && rows.every((r) => r.states.every((s) => s.l1Revision === 1 && s.l2Revision === 1))), SRC.state),
      I("ALL_ANSWERED_CORRECTLY", "Every reader got the event", "all 200, identical bodies", rows.map((r) => `${r.ok200}/${ctx.params.readers} 200, ${r.bodies.identical ? "identical" : "differ"}`).join("; "), verdict(rows.every((r) => r.ok200 === ctx.params.readers && r.bodies.identical)), SRC.http),
      dbInvariant(ph),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C06
export const C06 = {
  ...common, id: "C06", key: "stale-rebuild-race", title: "Stale rebuild race (version fencing)", dashboard: "reliability", needReplicas: 1,
  summary: "Controlled race: reader A loads version 1 and is paused before populating; writer B commits version 2; the fence advances; A resumes and tries to store version 1. Redis must reject it, Caffeine must never hold version 1, and the next read must return version 2.",
  concepts: ["resource revision", "Redis version fence", "atomic Lua population", "stale rebuild protection", "outbox invalidation"],
  params: [],
  presetSets: [],
  invariants: meta([
    ["A_LOADED_V1", "Reader A loaded version 1 and was paused", "gate reached with loaded revision 1"],
    ["B_COMMITTED_V2", "Writer B committed version 2", "PostgreSQL revision 2, status CANCELLED"],
    ["FENCE_ADVANCED", "The fence advanced to 2 before A resumed", "L2 fence 2, L1 watermark 2"],
    ["STALE_POPULATION_REJECTED", "The population of version 1 was rejected", "fence.rejected{stale_version} +1"],
    ["OBSOLETE_NEVER_CACHED", "Version 1 was never held by L1 or L2", "no sample of L1 or L2 showed revision 1"],
    ["NEXT_READ_V2", "The next read returns version 2", "CANCELLED on both replicas; L1 and L2 revision 2"],
    ["ADMISSION_AUTHORITATIVE", "Admission refuses the cancelled event on its own authority", "join answers 409 CANCELLED"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.populate, CACHE_FILES.invalidate, CACHE_FILES.l1, CACHE_FILES.relay, CACHE_FILES.migration],
  tests: [`${TESTS}/EventDetailCacheIntegrationTests.java`, `${TESTS}/EventRevisionTriggerTests.java`],
  limitations: [...CACHE_LIMITATIONS, "CONTROLLED RACE: the pause is a lab-only gate (CacheLabControls.arm) between the origin load and the population; it exists only while the lab overlay is active and is released by this scenario.", "'L1 and L2 never held version 1' is established by sampling the replica's state every ~15 ms from the pause until the end; a state shorter than the sampling interval could be missed. The authoritative check is the rejection counter, the Lua script's atomic refusal and its unit test.", "Reader A's retry (origin.max-attempts = 2) returns version 2; the brief variant 'A answers with version 1, uncached' is covered by the integration test with max-attempts = 1."],
  async prepare(ctx) { await ctx.cacheEvent("C06 race", 50); },
  async run(ctx) {
    const cl = ctx.cl, r1 = cl.replicas[0], ev = ctx.events[0], x = (ctx.cr.extra.c06 = { seen: [], stages: {} });
    const seen = new Set(); let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const s = await cl.state(r1, ev.id);
        if (s) { if (s.l1?.present && s.l1.revision != null) seen.add(`L1:${s.l1.revision}`); if (s.l2?.dataRevision != null) seen.add(`L2:${s.l2.dataRevision}`); }
        await sleep(15);
      }
    })();
    await ctx.measure("stale rebuild race", { event: ev.id }, async () => {
      await cl.arm(r1, ev.id); ctx.tl("gate armed on replica-1: the next rebuild of the event pauses before it populates");
      const tStart = Date.now();
      const readerA = cl.read(r1, ev.id);
      const got = await awaitState(ctx, r1, ev.id, (s) => s.gate?.reached === true, 10_000);
      x.stages.paused = got?.state ?? null;
      x.loadedRevision = got?.state?.gate?.loadedRevision ?? null;
      ctx.tl(`reader A loaded revision ${x.loadedRevision} from PostgreSQL and is paused (${got ? "gate reached" : "GATE NOT REACHED"})`);
      x.pausedL1 = got?.state?.l1?.present ?? null; x.pausedL2 = got?.state?.l2?.dataRevision ?? null;

      const tB = Date.now();
      const cancelStatus = await ctx.cancelEvent(ev);
      x.cancelStatus = cancelStatus;
      x.pg = await ctx.deps.pg.eventRevision(ev.id);
      ctx.tl(`writer B committed: cancel answered HTTP ${cancelStatus}; PostgreSQL revision ${x.pg?.revision}, status ${x.pg?.status}`);
      const fenceMs = await cl.waitFence(ev.id, 2, { timeoutMs: 8000, watermarks: false });
      const wm = await awaitState(ctx, r1, ev.id, (s) => (s.l1?.watermark ?? 0) >= 2 && (s.l2?.fence ?? 0) >= 2, 8000);
      x.fenceMs = fenceMs === null ? null : Date.now() - tB; x.beforeRelease = wm?.state ?? null;
      ctx.tl(`fence advanced: L2 fence ${wm?.state?.l2?.fence ?? "?"}, replica-1 L1 watermark ${wm?.state?.l1?.watermark ?? "?"} (${x.fenceMs} ms after the commit)`);

      await cl.release(r1, ev.id); ctx.tl("gate released: reader A resumes and attempts to populate revision 1");
      const aRes = await readerA;
      x.readerA = { status: aRes.status, body: aRes.json ? { status: aRes.json.status, id: aRes.json.id } : null, totalMs: Date.now() - tStart };
      ctx.tl(`reader A answered HTTP ${aRes.status} with status ${aRes.json?.status}`);
      await sleep(250);
      x.afterResume = await cl.state(r1, ev.id);
      const n1 = await cl.read(r1, ev.id), n2 = cl.replicas[1]?.up ? await cl.read(cl.replicas[1], ev.id) : null;
      x.next = { replica1: n1.json?.status ?? null, replica2: n2?.json?.status ?? null };
      x.final = await cl.state(r1, ev.id);
      ctx.tl(`next read returned ${n1.json?.status}; L1 revision ${x.final?.l1?.revision}, L2 revision ${x.final?.l2?.dataRevision}`);
      x.join = await joinOnce(ctx, ev);
      return { results: [aRes, n1, ...(n2 ? [n2] : [])], stats: null, wallMs: Date.now() - tStart };
    }, { pk: false });
    sampling = false; await sampler;
    x.seen = [...seen];
    ctx.cr.headline = ctx.cr.phases[0];
  },
  invariantsFor(ctx) {
    const x = ctx.cr.extra.c06 ?? {}, ph = ctx.cr.phases[0], d1 = ph?.perReplica?.["replica-1"];
    if (!ph || !x.stages) return [I("A_LOADED_V1", "Race measured", "a measured phase", "none", "INCONCLUSIVE", SRC.state)];
    const seen = x.seen ?? [];
    const v1 = seen.filter((s) => s.endsWith(":1"));
    return [
      I("A_LOADED_V1", "Reader A loaded version 1 and was paused", "gate reached with loaded revision 1", `gate reached: ${x.loadedRevision !== null && x.loadedRevision !== undefined}, loaded revision ${x.loadedRevision}; while paused L1 present: ${x.pausedL1}, L2 revision: ${x.pausedL2 ?? "none"}`, verdict(x.loadedRevision === 1 && x.pausedL1 === false && x.pausedL2 === null, x.loadedRevision == null), SRC.state),
      I("B_COMMITTED_V2", "Writer B committed version 2", "PostgreSQL revision 2, status CANCELLED", `cancel HTTP ${x.cancelStatus}; PostgreSQL revision ${x.pg?.revision}, status ${x.pg?.status}`, verdict(x.pg?.revision === 2 && x.pg?.status === "CANCELLED", !x.pg), SRC.pg),
      I("FENCE_ADVANCED", "The fence advanced to 2 before A resumed", "L2 fence 2 and L1 watermark 2", `L2 fence ${x.beforeRelease?.l2?.fence ?? "none"}, L1 watermark ${x.beforeRelease?.l1?.watermark ?? "none"} after ${x.fenceMs ?? "N/A"} ms`, verdict((x.beforeRelease?.l2?.fence ?? 0) >= 2 && (x.beforeRelease?.l1?.watermark ?? 0) >= 2, !x.beforeRelease), SRC.state),
      I("STALE_POPULATION_REJECTED", "The population of version 1 was rejected", "fence.rejected{stale_version} +1 on replica-1, no accepted population of revision 1", `rejected stale ${d1?.fence.rejectedStale}, rejected total ${d1?.fence.rejectedTotal}; accepted ${d1?.fence.accepted}`, verdict(d1?.fence.rejectedStale === 1, !d1), SRC.counters),
      I("OBSOLETE_NEVER_CACHED", "Version 1 was never held by L1 or L2", "no sample showed revision 1 (~15 ms sampling)", `revisions observed: ${seen.join(", ") || "none"}`, verdict(v1.length === 0 && seen.length > 0, seen.length === 0), SRC.state),
      I("NEXT_READ_V2", "The next read returns version 2", "CANCELLED on every replica; L1 and L2 revision 2", `reader A: ${x.readerA?.body?.status}; next read: replica-1 ${x.next?.replica1}, replica-2 ${x.next?.replica2 ?? "n/a"}; replica-1 L1 revision ${x.final?.l1?.revision}, L2 revision ${x.final?.l2?.dataRevision}`,
        verdict(x.next?.replica1 === "CANCELLED" && (x.next?.replica2 ?? "CANCELLED") === "CANCELLED" && x.final?.l1?.revision === 2 && x.final?.l2?.dataRevision === 2 && x.readerA?.body?.status === "CANCELLED", !x.final), SRC.http),
      I("ADMISSION_AUTHORITATIVE", "Admission refuses the cancelled event on its own authority", "409 CANCELLED", `join answered HTTP ${x.join?.status} ${x.join?.code ?? ""}`, verdict(x.join?.status === 409 && x.join?.code === "CANCELLED", !x.join), SRC.admission),
    ];
  },
};
