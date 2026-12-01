// C07-C12: cross-instance invalidation, Redis failure, hot-key benchmark, lock lease expiry, missed invalidation, cache penetration.
import { randomUUID } from "node:crypto";
import { num } from "../lib/params.js";
import { compose, exec, sleep } from "../lib/env.js";
import { parseMeters, aggregate, median, range, reductionPct, increasePct, dbEvidence, sameBody } from "../lib/cachelab.js";
import { summarize } from "../lib/stats.js";
import { Blocked } from "./common.js";
import { I, SRC, verdict, meta, dbInvariant, awaitState, joinOnce, CACHE_FILES, CACHE_LIMITATIONS, TESTS } from "./cache-common.js";

const common = { kind: "cache", group: "cache" };
const iso = (ms) => new Date(ms).toISOString();

// ------------------------------------------------------------------------------------------------ C07
export const C07 = {
  ...common, id: "C07", key: "cross-instance-invalidation", title: "Cross-instance invalidation", dashboard: "reliability", needReplicas: 2,
  summary: "Both replicas hold the event in Caffeine. A committed change (admin cancel) must travel PostgreSQL trigger -> outbox -> relay -> Redis fence and pub/sub -> both L1 caches. The propagation latency is measured by polling both replicas every 10 ms.",
  concepts: ["transactional outbox", "outbox relay", "Redis pub/sub fan-out", "monotonic fence", "bounded staleness"],
  params: [],
  presetSets: [],
  invariants: meta([
    ["COMMITTED_REVISION", "The change is committed with a new revision", "PostgreSQL revision 2, status CANCELLED"],
    ["FENCE_AND_L2_INVALIDATED", "Redis fence advanced and the old L2 entry is gone", "fence 2, no L2 entry of revision 1"],
    ["BOTH_L1_INVALIDATED", "Both replicas dropped the stale L1 entry", "within 5 s of the commit"],
    ["NEXT_READ_UPDATED", "Both replicas serve the new version", "status CANCELLED, L1 revision 2"],
    ["DELIVERY_MECHANISM", "The invalidation was delivered by the relay and pub/sub", "relay processed >= 1, pub/sub processed >= 1 on the other replica"],
  ]),
  sourceFiles: [CACHE_FILES.migration, CACHE_FILES.relay, CACHE_FILES.subscriber, CACHE_FILES.invalidate, CACHE_FILES.l1],
  tests: [`${TESTS}/CacheInvalidationIntegrationTests.java`, `${TESTS}/EventRevisionTriggerTests.java`],
  limitations: [...CACHE_LIMITATIONS, "Propagation time = the first poll (10 ms interval, plus the HTTP round trip of the state endpoint) that shows the entry gone; it is measured from the cancel request and from its response, both are reported. The relay polls the outbox every 200 ms, so about 100-200 ms is the design floor.", "Only the first revision change of the event is observed (one admin cancel); the longer ordering and duplicate cases are covered by the integration tests."],
  async prepare(ctx) { await ctx.cacheEvent("C07 invalidation", 50); },
  async run(ctx) {
    const cl = ctx.cl, reps = cl.active(), ev = ctx.events[0], x = (ctx.cr.extra.c07 = {});
    await cl.strategyAll("FULL");
    for (const r of reps) await cl.read(r, ev.id);
    x.before = await Promise.all(reps.map((r) => cl.state(r, ev.id)));
    ctx.tl(`both replicas hold revision ${x.before.map((s) => s?.l1?.revision).join(" and ")} in L1`);
    const obs = {};
    let polling = true;
    const tReq = Date.now();
    const pollers = reps.map((r) => (async () => {
      while (polling && !ctx.stopped) {
        const s = await cl.state(r, ev.id), now = Date.now();
        if (s && obs[r.name] === undefined && (s.l1?.present === false || (s.l1?.revision ?? 0) >= 2)) obs[r.name] = { at: now, state: s };
        if (s && obs.l2 === undefined && (s.l2?.fence ?? 0) >= 2) obs.l2 = { at: now, state: s };
        await sleep(10);
      }
    })());
    const { ph } = await ctx.measure("invalidation of one committed change", { event: ev.id }, async () => {
      const status = await ctx.cancelEvent(ev);
      x.tAck = Date.now(); x.cancelStatus = status;
      ctx.tl(`admin cancel answered HTTP ${status}`);
      const dl = Date.now() + 8000;
      while (Date.now() < dl && !reps.every((r) => obs[r.name])) await sleep(20);
      polling = false; await Promise.all(pollers);
      x.pg = await ctx.deps.pg.eventRevision(ev.id);
      x.propagation = Object.fromEntries(reps.map((r) => [r.name, obs[r.name] ? { sinceRequestMs: obs[r.name].at - tReq, sinceResponseMs: obs[r.name].at - x.tAck, at: iso(obs[r.name].at) } : null]));
      x.fenceSeenAt = obs.l2 ? { sinceRequestMs: obs.l2.at - tReq, at: iso(obs.l2.at) } : null;
      for (const r of reps) if (obs[r.name]) ctx.tl(`${r.name}: L1 entry invalidated ${obs[r.name].at - tReq} ms after the cancel request`);
      x.reads = [];
      for (const r of reps) x.reads.push(await cl.read(r, ev.id));
      x.after = await Promise.all(reps.map((r) => cl.state(r, ev.id)));
      return { results: x.reads, stats: null, wallMs: 0 };
    }, { pk: false });
    ctx.cr.headline = ph;
  },
  invariantsFor(ctx) {
    const x = ctx.cr.extra.c07 ?? {}, ph = ctx.cr.phases[0], reps = ctx.cl.active();
    if (!ph || !x.propagation) return [I("COMMITTED_REVISION", "Invalidation measured", "a measured phase", "none", "INCONCLUSIVE", SRC.state)];
    const prop = x.propagation, names = reps.map((r) => r.name);
    const maxMs = Math.max(...names.map((n) => prop[n]?.sinceRequestMs ?? Infinity));
    const per = ph.perReplica;
    const relayTotal = names.reduce((s, n) => s + per[n].invalidation.processedRelay, 0);
    const pubsubOthers = names.filter((n) => (per[n].invalidation.processedRelay === 0)).reduce((s, n) => s + per[n].invalidation.processedPubsub, 0);
    return [
      I("COMMITTED_REVISION", "The change is committed with a new revision", "PostgreSQL revision 2, status CANCELLED", `cancel HTTP ${x.cancelStatus}; PostgreSQL revision ${x.pg?.revision}, status ${x.pg?.status}`, verdict(x.pg?.revision === 2 && x.pg?.status === "CANCELLED", !x.pg), SRC.pg),
      I("FENCE_AND_L2_INVALIDATED", "Redis fence advanced and the old L2 entry is gone", "fence 2; L2 entry absent or revision 2", x.after?.map((s) => `fence ${s?.l2?.fence}, L2 revision ${s?.l2?.dataRevision ?? "none"}`).join(" / ") + (x.fenceSeenAt ? `; fence seen ${x.fenceSeenAt.sinceRequestMs} ms after the request` : ""),
        verdict(x.after?.every((s) => (s?.l2?.fence ?? 0) >= 2 && (s?.l2?.dataRevision == null || s.l2.dataRevision >= 2)), !x.after), SRC.state),
      I("BOTH_L1_INVALIDATED", "Both replicas dropped the stale L1 entry", "within 5000 ms of the commit", names.map((n) => `${n}: ${prop[n] ? `${prop[n].sinceRequestMs} ms after the request (${prop[n].sinceResponseMs} ms after its response)` : "NOT observed"}`).join("; "), verdict(maxMs <= 5000, !isFinite(maxMs) && false), SRC.state),
      I("NEXT_READ_UPDATED", "Both replicas serve the new version", "CANCELLED; L1 revision 2", x.reads?.map((r, i) => `${names[i]}: ${r.json?.status} (L1 revision ${x.after?.[i]?.l1?.revision})`).join("; "), verdict(x.reads?.every((r, i) => r.json?.status === "CANCELLED" && x.after?.[i]?.l1?.revision === 2), !x.reads), SRC.http),
      I("DELIVERY_MECHANISM", "The invalidation was delivered by the relay and pub/sub", "relay processed >= 1 (on one replica), pub/sub processed >= 1", names.map((n) => `${n}: relay ${per[n].invalidation.processedRelay}, pub/sub ${per[n].invalidation.processedPubsub}, published ${per[n].invalidation.published}`).join("; "), verdict(relayTotal >= 1 && names.every((n) => per[n].invalidation.processedRelay + per[n].invalidation.processedPubsub >= 1)), SRC.counters),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C08
export const C08 = {
  ...common, id: "C08", key: "redis-failure", title: "Redis failure and fallback", dashboard: "reliability", needReplicas: 1,
  summary: "The READ-CACHE Redis client of one replica is made to fail (simulated at the client). Valid L1 entries must keep serving; a cold read must reach PostgreSQL through local single-flight and a bounded bulkhead; admission must be unaffected; recovery must restore normal operation.",
  concepts: ["graceful degradation", "bulkhead", "circuit breaker", "L1 survives L2 outage", "admission independence"],
  params: [
    num("readers", "Concurrent readers (cold burst)", 50, 5, 200, { unit: "readers" }),
    num("unknownIds", "Cold keys at once (bounded fallback)", 300, 20, 1000, { unit: "keys" }),
    num("faultSeconds", "Fault duration (safety limit)", 60, 30, 120, { unit: "s" }),
  ],
  presetSets: [],
  invariants: meta([
    ["FAULT_ACTIVE", "The read-cache Redis client was failing", "state endpoint shows the fault; Redis errors counted"],
    ["L1_SERVES_DURING_OUTAGE", "Warm reads were served by L1 during the outage", "no metadata loads, no 5xx"],
    ["COLD_FALLBACK_ONE_LOAD", "A cold burst reached PostgreSQL through ONE load", "metadata loads = 1, fallback{redis_unavailable} >= 1"],
    ["FALLBACK_BOUNDED", "Many cold keys at once were all answered within a bound", "every request answered (200, 404 or 503 with Retry-After), none timed out"],
    ["ADMISSION_UNAFFECTED", "Registration admission worked during the fault", "join 202 QUEUED, then CONFIRMED"],
    ["RECOVERY_RESTORES_L2", "After recovery the cache is served from L2 again", "L2 hit, no PostgreSQL load"],
  ]),
  sourceFiles: [CACHE_FILES.l2, CACHE_FILES.orchestrator, CACHE_FILES.origin, CACHE_FILES.lab],
  tests: [`${TESTS}/EventDetailCacheIntegrationTests.java`, `${TESTS}/RedisReadCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "READ-CACHE REDIS CLIENT FAILURE, SIMULATED AT THE CLIENT: the lab makes the read-cache connection of ONE replica throw as if Redis were unreachable. Redis itself, the admission connection and the other replica stay up (the shared Redis is never paused by the lab). A real `docker pause` of Redis is covered by the integration test aRealPausedRedisIsBoundedByTheTimeoutAndTheCacheRecoversAfterwards.", "The invalidation relay of the failing replica also stops while the fault is active (it uses the same client); the other replica keeps relaying.", "The fault switch ends by itself after the configured seconds and is always cleared by the scenario."],
  async prepare(ctx) {
    await ctx.cacheEvent("C08 redis failure", 50);
    await ctx.provisionUsers(1);
  },
  async warmup(ctx) { await ctx.fetchParticipants(1); },
  async run(ctx) {
    const cl = ctx.cl, r1 = cl.replicas[0], ev = ctx.events[0], x = (ctx.cr.extra.c08 = {});
    await cl.strategyAll("FULL");
    await cl.read(r1, ev.id);
    x.warm = await cl.state(r1, ev.id);
    ctx.tl(`warm: L1 revision ${x.warm?.l1?.revision}, L2 revision ${x.warm?.l2?.dataRevision}`);
    await cl.redisFault(r1, ctx.params.faultSeconds);
    x.faultState = await cl.state(r1, ev.id);
    ctx.tl("read-cache Redis client of replica-1 set to FAIL (simulated at the client)");
    // 1. warm reads during the outage
    const { ph: p1 } = await ctx.measure("warm reads during the outage", { fault: true }, () => cl.pool([{ replica: r1, id: ev.id }], 300, 20), { pk: false });
    // 2. cold burst during the outage
    await cl.lab(r1, "POST", `/evict/${ev.id}`);
    const { ph: p2, out: o2 } = await ctx.measure(`cold burst of ${ctx.params.readers} readers during the outage`, { fault: true }, () => cl.burst(Array.from({ length: ctx.params.readers }, () => ({ replica: r1, id: ev.id }))), { pk: false });
    x.coldBody = sameBody(o2.results);
    // 3. many distinct cold keys during the outage
    const ids = Array.from({ length: ctx.params.unknownIds }, () => randomUUID());
    const { ph: p3, out: o3 } = await ctx.measure(`${ids.length} distinct cold keys during the outage`, { fault: true }, () => cl.burst(ids.map((id) => ({ replica: r1, id }))), { pk: false });
    x.keys = { ok: o3.results.filter((r) => r.status === 404 && r.json?.code === "EVENT_NOT_FOUND").length, unavailable: o3.results.filter((r) => r.status === 503 && r.json?.code === "EVENT_READ_UNAVAILABLE").length,
      retryAfterOnAll503: o3.results.filter((r) => r.status === 503).every((r) => r.retryAfter), other: o3.results.filter((r) => !(r.status === 404 || r.status === 503)).length, otherKinds: o3.results.filter((r) => !(r.status === 404 || r.status === 503)).reduce((m, r) => { const k = r.error ?? String(r.status); m[k] = (m[k] ?? 0) + 1; return m; }, {}), wallMs: o3.wallMs };
    // 4. admission during the outage
    const join = await joinOnce(ctx, ev);
    x.join = { status: join.status, state: join.json?.status ?? null };
    const p = ctx.participants[0]; let final = null; const dl = Date.now() + 15_000;
    while (Date.now() < dl && !ctx.stopped) { const s = await ctx.status(p, ev); final = s.json?.status ?? null; if (final === "CONFIRMED") break; await sleep(300, ctx.signal); }
    x.join.final = final;
    ctx.tl(`admission during the fault: HTTP ${join.status} ${x.join.state}, then ${final}`);
    x.faultStillActive = (await cl.state(r1, ev.id))?.redisFaultActive ?? null;
    // 5. recovery
    await cl.redisFault(r1, 0);
    ctx.tl("fault cleared (circuit reset)");
    // Not /evict: that would also remove the L2 entry. Wait for the 15 s L1 TTL to drop the entry, so the next read must go to L2.
    const expired = await awaitState(ctx, r1, ev.id, (s) => s.l1?.present === false, 25_000, 250);
    x.l1ExpiredAfterMs = expired?.ms ?? null;
    ctx.tl(`L1 entry expired by TTL (${x.l1ExpiredAfterMs} ms wait); L2 still holds revision ${expired?.state?.l2?.dataRevision}`);
    const { ph: p4 } = await ctx.measure("first read after recovery (L1 empty)", { fault: false }, async () => { const res = await cl.read(r1, ev.id); return { results: [res], stats: null, wallMs: res.ms }; }, { pk: false });
    ctx.cr.extra.c08.phaseLabels = [p1, p2, p3, p4].map((p) => p.label);
    ctx.cr.headline = p2;
    ctx.cr.comparison = [p1, p2, p3, p4].map((p) => ({ label: p.label, reads: p.delta.reads.total, originDetail: p.delta.origin.detail, l1: p.delta.reads.l1, l2: p.delta.reads.l2, fallback: p.delta.fallback.redisUnavailable, redisErrors: p.delta.redisErrors, bulkheadRejected: p.delta.fallback.rejected, errors5xx: p.client?.infrastructureErrors ?? 0, p95: p.client?.latencyMs?.p95 ?? null }));
  },
  invariantsFor(ctx) {
    const x = ctx.cr.extra.c08 ?? {}, [p1, p2, p3, p4] = ctx.cr.phases;
    if (!p4) return [I("FAULT_ACTIVE", "Outage measured", "four measured phases", `${ctx.cr.phases.length} phase(s)`, "INCONCLUSIVE", SRC.counters)];
    const totalErr = p2.delta.redisErrors + p3.delta.redisErrors;
    const keysAnswered = (x.keys?.ok ?? 0) + (x.keys?.unavailable ?? 0);
    return [
      I("FAULT_ACTIVE", "The read-cache Redis client was failing", "fault visible in state; Redis errors counted", `state redisFaultActive=${x.faultState?.redisFaultActive}; still active after the tests: ${x.faultStillActive}; Redis errors counted ${totalErr}`, verdict(x.faultState?.redisFaultActive === true && x.faultStillActive === true && totalErr > 0, !x.faultState), SRC.state),
      I("L1_SERVES_DURING_OUTAGE", "Warm reads were served by L1 during the outage", "0 metadata loads, 0 Redis errors, 0 5xx", `${p1.client.requests} reads: L1 ${p1.delta.reads.l1}, metadata loads ${p1.delta.origin.detail}, Redis errors ${p1.delta.redisErrors}, 5xx ${p1.client.infrastructureErrors}`, verdict(p1.delta.reads.l1 === p1.client.requests && p1.delta.origin.detail === 0 && p1.client.infrastructureErrors === 0), SRC.counters),
      I("COLD_FALLBACK_ONE_LOAD", "A cold burst reached PostgreSQL through ONE load", "metadata loads = 1; fallback redis_unavailable >= 1; all 200 identical", `${p2.client.requests} readers: ${p2.delta.origin.detail} metadata load(s), fallback ${p2.delta.fallback.redisUnavailable}, coalesced ${p2.delta.reads.coalesced}; 200s ${p2.client.byStatus["200"] ?? 0}, bodies ${x.coldBody?.identical ? "identical" : "differ"}`,
        verdict(p2.delta.origin.detail === 1 && p2.delta.fallback.redisUnavailable >= 1 && (p2.client.byStatus["200"] ?? 0) === p2.client.requests && x.coldBody?.identical), SRC.counters),
      I("FALLBACK_BOUNDED", "Many cold keys at once were all answered within a bound", "all answered (404 or 503 + Retry-After); none timed out", `${p3.client.requests} keys in ${x.keys?.wallMs} ms: ${x.keys?.ok} x 404, ${x.keys?.unavailable} x 503 (Retry-After on all: ${x.keys?.retryAfterOnAll503}), other ${x.keys?.other} ${JSON.stringify(x.keys?.otherKinds ?? {})}; metadata loads ${p3.delta.origin.detail}, bulkhead refusals ${p3.delta.fallback.rejected}`,
        verdict(keysAnswered === p3.client.requests && x.keys?.retryAfterOnAll503 && x.keys?.wallMs < 20_000 && p3.delta.origin.detail <= p3.client.requests), SRC.http),
      I("ADMISSION_UNAFFECTED", "Registration admission worked during the fault", "join 202 QUEUED, then CONFIRMED", `join HTTP ${x.join?.status} ${x.join?.state}; final state ${x.join?.final}`, verdict(x.join?.status === 202 && x.join?.final === "CONFIRMED", !x.join), SRC.admission),
      I("RECOVERY_RESTORES_L2", "After recovery the cache is served from L2 again", "L2 hit; 0 metadata loads", `after recovery: L2 hits ${p4.delta.reads.l2}, metadata loads ${p4.delta.origin.detail}, Redis errors ${p4.delta.redisErrors}`, verdict(p4.delta.reads.l2 === 1 && p4.delta.origin.detail === 0 && p4.delta.redisErrors === 0), SRC.counters),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C09
const parseHikari = (text, name) => { const m = text.match(new RegExp(`^${name}\\{[^}]*\\}\\s+([0-9.eE+-]+)`, "m")); return m ? Number(m[1]) : null; };
const num0 = (x) => (typeof x === "number" ? x : null);
export const C09 = {
  ...common, dbEvidence: true, id: "C09", key: "hot-key-benchmark", title: "Hot-key benchmark", dashboard: "performance", needReplicas: 1,
  summary: "A constant arrival rate of reads of ONE hot event against ONE replica, uncached versus multi-layer, in interleaved trials after a warm-up. Reports median and min..max of throughput, latency percentiles, database load, CPU, memory and connection-pool use.",
  concepts: ["k6 constant-arrival-rate", "warm-up", "repeated trials", "median and variability", "database load reduction"],
  params: [
    num("rate", "Arrival rate", 300, 50, 1500, { unit: "req/s", presets: [150, 300, 600] }),
    num("durationSec", "Measured duration per trial", 20, 5, 60, { unit: "s" }),
    num("repeats", "Trials per configuration", 3, 3, 7, { unit: "trials" }),
    num("warmupSec", "Warm-up per configuration", 10, 0, 30, { unit: "s" }),
  ],
  presetSets: [{ label: "300 req/s, 3 x 20 s", params: { rate: 300, durationSec: 20, repeats: 3, warmupSec: 10 } }],
  crossCheck: (v) => (v.repeats * 2 * (v.durationSec + 12) + 2 * v.warmupSec > 520 ? ["trials x (duration + overhead) must fit in about 520 s"] : []),
  invariants: meta([
    ["ENOUGH_TRIALS", "At least three measured trials per configuration", ">= 3"],
    ["EQUIVALENT_WORKLOAD", "Both configurations received the same load", "requests within 3 % of rate x duration, dropped iterations <= 0.5 % (otherwise the trial was disturbed and the comparison is INCONCLUSIVE)"],
    ["NO_FAILED_REQUESTS", "No failed requests", "0 in every trial"],
    ["ORIGIN_LOADS_REDUCED", "The multi-layer path avoided the metadata loads", "metadata loads per trial <= 2 (hot key) vs the uncached count"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l1, CACHE_FILES.origin, "perf-lab/k6/c09.js"],
  tests: ["perf-lab/k6/c09.js"],
  limitations: [...CACHE_LIMITATIONS, "k6 runs in a container on the same machine and reaches the replica container directly (not through the edge), so the figures isolate the read path from nginx and Keycloak.", "The uncached configuration is a lab-only strategy switch; it also loads the seat count on every read (two statements per request).", "Both replicas run during the benchmark; only replica-1 receives the load, replica-2 only polls the outbox (a few statements per second).", "docker stats reports container CPU as a percentage of one core (it can exceed 100 %); samples are taken every few seconds, so peaks can be missed.", "Trials are short (seconds) and few; the spread between trials is reported, and no figure is extrapolated to production."],
  async prepare(ctx) {
    if (!ctx.cfg.overlayPresent) throw new Blocked("k6 is not available: the lab overlay (deploy/perf-lab/docker-compose.perf.yml) is not present.");
    const svc = await compose(ctx.cfg, ["--profile", "k6", "config", "--services"], { timeoutMs: 20_000 });
    if (svc.code !== 0 || !svc.stdout.split("\n").map((s) => s.trim()).includes("k6")) throw new Blocked("k6 is not available: Docker Compose could not read the k6 service of the lab overlay.");
    const ps = await exec("docker", ["ps", "--filter", `label=com.docker.compose.project=${ctx.cfg.composeProject}`, "--filter", "publish=8084", "--format", "{{.Names}}"], { timeoutMs: 8000 });
    ctx.cr.extra.container = ps.stdout.trim().split("\n")[0] || null;
    if (!ctx.cr.extra.container) throw new Blocked("the activity-service container that publishes 127.0.0.1:8084 could not be determined (docker ps).");
    await ctx.cacheEvent("C09 hot key", 50);
  },
  async run(ctx) {
    const cl = ctx.cl, r1 = cl.replicas[0], ev = ctx.events[0], p = ctx.params, container = ctx.cr.extra.container;
    const trials = []; ctx.cr.extra.c09 = { trials, warmups: [], container, target: `http://${container}:8084` };
    const k6 = async (label, tags, durationSec) => {
      const args = ["--profile", "k6", "run", "--rm", "-T", "-e", `TARGET=http://${container}:8084`, "-e", `EVENT_ID=${ev.id}`, "-e", `RATE=${p.rate}`, "-e", `DURATION_S=${durationSec}`, "-e", "MAX_VUS=250", "k6", "run"];
      if (ctx.health?.prometheus === "UP") args.push("-o", "experimental-prometheus-rw", "--tag", `testid=${ctx.runId}`, "--tag", `variant=${tags.variant}`, "--tag", `phase=${tags.phase}`);
      args.push("/scripts/c09.js");
      ctx.tl(`k6 ${label} started (${p.rate} req/s for ${durationSec} s)`);
      const r = await compose(ctx.cfg, args, { timeoutMs: (durationSec + 90) * 1000, signal: ctx.signal });
      const m = r.stdout.match(/@@K6SUMMARY@@(\{.*\})/);
      if (!m) { ctx.gap(`k6 produced no summary for ${label} (exit ${r.code}${r.timedOut ? ", timed out" : ""})`); return null; }
      try { return JSON.parse(m[1]); } catch { ctx.gap(`k6 summary of ${label} could not be parsed`); return null; }
    };
    const VAR = [{ key: "uncached", strategy: "UNCACHED", label: "Uncached (every read loads PostgreSQL)" }, { key: "multilayer", strategy: "FULL", label: "Multi-layer cache (FULL)" }];
    const prepareVariant = async (v) => { await cl.strategyAll(v.strategy); if (v.key === "multilayer") { await cl.evictAll(ev.id); await cl.read(r1, ev.id); } };
    if (p.warmupSec > 0) for (const v of VAR) {
      if (ctx.stopped) break;
      await prepareVariant(v);
      const w = await k6(`warm-up ${v.key}`, { variant: v.key, phase: "warmup" }, p.warmupSec);
      ctx.cr.extra.c09.warmups.push({ variant: v.key, rate: w?.http_reqs?.rate ?? null, p95: w?.http_req_duration?.p95 ?? null });
    }
    for (let t = 1; t <= p.repeats && !ctx.stopped; t++) {
      const order = t % 2 === 1 ? VAR : [...VAR].reverse();
      for (const v of order) {
        if (ctx.stopped) break;
        ctx.progress("RUNNING", (t - 1) * 2 + (order[0] === v ? 0 : 1), p.repeats * 2, `trial ${t}/${p.repeats}: ${v.key}`);
        await prepareVariant(v);
        const samples = { hikariActive: [], hikariPending: [], cpu: [], memMiB: [] };
        let sampling = true;
        const sampler = (async () => {
          while (sampling && !ctx.stopped) {
            try {
              const txt = await (await fetch(`${r1.url}/actuator/prometheus`, { signal: AbortSignal.timeout(2500) })).text();
              const a = parseHikari(txt, "hikaricp_connections_active"), pn = parseHikari(txt, "hikaricp_connections_pending");
              if (a !== null) samples.hikariActive.push(a); if (pn !== null) samples.hikariPending.push(pn);
            } catch { /* a missed sample */ }
            await sleep(1000);
          }
        })();
        const statsLoop = (async () => {
          while (sampling && !ctx.stopped) {
            const r = await exec("docker", ["stats", "--no-stream", "--format", "{{.CPUPerc}}|{{.MemUsage}}", container], { timeoutMs: 8000 });
            if (r.code === 0) { const [c, mem] = r.stdout.trim().split("|"); const cpu = parseFloat(c); const mm = (mem ?? "").match(/([0-9.]+)\s*(MiB|GiB)/); if (Number.isFinite(cpu)) samples.cpu.push(cpu); if (mm) samples.memMiB.push(Number(mm[1]) * (mm[2] === "GiB" ? 1024 : 1)); }
          }
        })();
        const { ph, out } = await ctx.measure(`trial ${t} · ${v.key}`, { variant: v.key, trial: t, strategy: v.strategy }, async () => {
          const s = await k6(`trial ${t} ${v.key}`, { variant: v.key, phase: `trial${t}` }, p.durationSec);
          sampling = false; await Promise.all([sampler, statsLoop]);
          return { k6: s };
        });
        sampling = false;
        const s = out.k6, d = ph.delta;
        const requests = s?.http_reqs?.count ?? null;
        trials.push({ trial: t, variant: v.key, rps: num0(s?.http_reqs?.rate), requests, p50: num0(s?.http_req_duration?.p50), p95: num0(s?.http_req_duration?.p95), p99: num0(s?.http_req_duration?.p99), max: num0(s?.http_req_duration?.max), avg: num0(s?.http_req_duration?.avg),
          failed: num0(s?.failed?.fails) ?? null, dropped: num0(s?.dropped_iterations), vusMax: num0(s?.vus_max), originDetail: d.origin.detail, originSeats: d.origin.seats, originTotal: d.origin.total, dbScans: ph.dbScans, db: ph.db,
          l1Reads: d.reads.l1, originReads: d.reads.origin, cpuAvg: samples.cpu.length ? Math.round(samples.cpu.reduce((a, b) => a + b, 0) / samples.cpu.length * 10) / 10 : null, cpuMax: samples.cpu.length ? Math.max(...samples.cpu) : null,
          memMaxMiB: samples.memMiB.length ? Math.round(Math.max(...samples.memMiB)) : null, hikariActiveMax: samples.hikariActive.length ? Math.max(...samples.hikariActive) : null,
          hikariActiveAvg: samples.hikariActive.length ? Math.round(samples.hikariActive.reduce((a, b) => a + b, 0) / samples.hikariActive.length * 100) / 100 : null, hikariPendingMax: samples.hikariPending.length ? Math.max(...samples.hikariPending) : null, cpuSamples: samples.cpu.length });
        ctx.tl(`trial ${t} ${v.key}: ${requests} requests, ${s?.http_reqs?.rate?.toFixed?.(0)} req/s, p95 ${s?.http_req_duration?.p95?.toFixed?.(1)} ms, ${d.origin.detail} metadata loads`);
      }
    }
    await cl.strategyAll("FULL");
    const by = (k) => trials.filter((x) => x.variant === k);
    const agg = (k, f) => { const v = by(k).map(f); return { median: median(v), ...(range(v) ?? { min: null, max: null }) }; };
    const metrics = [["Throughput (req/s)", "rps"], ["P50 latency (ms)", "p50"], ["P95 latency (ms)", "p95"], ["P99 latency (ms)", "p99"], ["Metadata loads", "originDetail"], ["Seat-count loads", "originSeats"], ["Database table scans of group_events", "dbScans"], ["Failed requests", "failed"], ["CPU % of one core (avg of samples)", "cpuAvg"], ["Memory max (MiB)", "memMaxMiB"], ["Hikari connections active (max)", "hikariActiveMax"], ["Hikari active (avg)", "hikariActiveAvg"]];
    ctx.cr.comparison = metrics.map(([label, key]) => {
      const a = agg("uncached", (x) => x[key]), b = agg("multilayer", (x) => x[key]);
      const lowerBetter = key !== "rps";
      return { metric: label, key, uncached: a, multilayer: b, improvementPct: lowerBetter ? reductionPct(a.median, b.median) : increasePct(a.median, b.median), direction: lowerBetter ? "reduction" : "increase" };
    });
    const dbl = reductionPct(median(by("uncached").map((x) => x.originTotal)), median(by("multilayer").map((x) => x.originTotal)));
    ctx.cr.extra.c09.databaseLoadReductionPct = dbl;
    ctx.cr.extra.c09.config = { rate: p.rate, durationSec: p.durationSec, repeats: p.repeats, warmupSec: p.warmupSec };
    ctx.cr.headline = ctx.cr.phases.filter((x) => x.variant === "multilayer").slice(-1)[0] ?? ctx.cr.phases[ctx.cr.phases.length - 1];
    ctx.cr.runs = trials;
    ctx.cr.summary = `median ${Math.round(median(by("multilayer").map((x) => x.rps)) ?? 0)} req/s multi-layer vs ${Math.round(median(by("uncached").map((x) => x.rps)) ?? 0)} uncached; database load reduction ${dbl ?? "N/A"} % (measured)`;
  },
  invariantsFor(ctx) {
    const t = ctx.cr.extra.c09?.trials ?? [], cfgp = ctx.cr.extra.c09?.config;
    if (!t.length) return [I("ENOUGH_TRIALS", "Trials measured", ">= 3 per configuration", "no trial completed", "INCONCLUSIVE", SRC.http)];
    const by = (k) => t.filter((x) => x.variant === k), U = by("uncached"), M = by("multilayer");
    const expected = cfgp ? cfgp.rate * cfgp.durationSec : null;
    const within = t.every((x) => x.requests !== null && expected && Math.abs(x.requests - expected) / expected <= 0.03 && (x.dropped ?? 0) <= expected * 0.005);
    const failed = t.reduce((s, x) => s + (x.failed ?? 0), 0);
    return [
      I("ENOUGH_TRIALS", "At least three measured trials per configuration", ">= 3", `uncached ${U.length}, multi-layer ${M.length}`, verdict(U.length >= 3 && M.length >= 3, U.length === 0 || M.length === 0), SRC.http),
      I("EQUIVALENT_WORKLOAD", "Both configurations received the same load", `${expected} requests (+-3 %), dropped iterations <= 0.5 % (${Math.round(expected * 0.005)})`, t.map((x) => `${x.variant}#${x.trial}: ${x.requests} req, dropped ${x.dropped}`).join("; ").slice(0, 400), within ? "PASS" : "INCONCLUSIVE", SRC.http),
      I("NO_FAILED_REQUESTS", "No failed requests", "0 in every trial", `${failed} failed in ${t.length} trial(s)`, failed === 0 ? "PASS" : "INCONCLUSIVE", SRC.http),
      I("ORIGIN_LOADS_REDUCED", "The multi-layer path avoided the metadata loads", "multi-layer metadata loads <= 2 per trial; uncached loads ~ requests", `multi-layer per trial: ${M.map((x) => x.originDetail).join(", ")}; uncached per trial: ${U.map((x) => x.originDetail).join(", ")}`, verdict(M.every((x) => x.originDetail <= 2) && U.every((x) => x.originDetail >= 0.9 * (x.requests ?? Infinity))), SRC.counters),
      (() => { const rs = t.filter((x) => x.db).map((x) => x.db.result); const result = rs.includes("INCONCLUSIVE") ? "INCONCLUSIVE" : rs.includes("PASS") ? "PASS" : "NOT RUN";
        return I("DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads + measured background (needs >= 20 loads to be resolvable)", t.map((x) => `${x.variant}#${x.trial}: ${x.db?.note ?? "n/a"}`).join(" | ").slice(0, 700), result, SRC.pgstat); })(),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C10
export const C10 = {
  ...common, id: "C10", key: "lock-lease-expiry", title: "Lock lease expiry", dashboard: "reliability", needReplicas: 2,
  summary: "The rebuild leader on replica 1 stalls while holding the Redis lock until its lease expires. Replica 2 acquires the lock and completes the rebuild. When the old leader resumes it must not release the successor's lock nor overwrite the new entry.",
  concepts: ["lease-based lock", "ownership token", "compare-and-delete", "fencing", "duplicate origin read under failure"],
  params: [num("leaseSeconds", "Configured lock lease (read-cache.lock.lease)", 5, 1, 30, { unit: "s", description: "Declared assumption: the stack runs the default of 5 s. The scenario waits lease + 1.5 s" })],
  presetSets: [],
  invariants: meta([
    ["LEADER_STALLED_HOLDING_LOCK", "The first leader held the lock while paused", "lock held, entry not populated"],
    ["LEASE_EXPIRED", "The lease expired during the pause", "lock no longer held after lease + margin"],
    ["SUCCESSOR_REBUILT", "Replica 2 rebuilt the entry", "replica-2 metadata loads = 1, L2 revision 1"],
    ["OLD_OWNER_REJECTED", "The old leader's population was rejected", "fence.rejected{not_owner} +1, no accepted population on replica-1"],
    ["OLD_OWNER_COULD_NOT_RELEASE", "The old leader could not release the successor's lock", "lock.ownership.rejected{release} +1"],
    ["BOUNDED_DUPLICATE_LOAD", "Duplicate origin read is bounded", "exactly 2 metadata loads in total (one per leader), no third"],
    ["NO_INVALID_STATE", "No invalid cache state was created", "L2 revision 1 and L1 revision 1 on both replicas, lock free"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l2, CACHE_FILES.populate, CACHE_FILES.unlock],
  tests: [`${TESTS}/RedisReadCacheIntegrationTests.java`, `${TESTS}/EventDetailCacheIntegrationTests.java`],
  limitations: [...CACHE_LIMITATIONS, "CONTROLLED FAILURE: the stall is the lab-only rebuild gate; a real stall (GC pause, partition) is not reproduced. The lease length is the backend default (5 s) and is declared, not read from the replica.", "Duplicate origin loads under failure are expected and bounded; this scenario shows the SAFETY of the population, not an exactly-once guarantee."],
  async prepare(ctx) { await ctx.cacheEvent("C10 lease expiry", 50); },
  async run(ctx) {
    const cl = ctx.cl, [r1, r2] = cl.active(), ev = ctx.events[0], lease = ctx.params.leaseSeconds, x = (ctx.cr.extra.c10 = {});
    await cl.strategyAll("FULL");
    await ctx.measure("lease expiry", { event: ev.id }, async () => {
      await cl.arm(r1, ev.id);
      const readerA = cl.read(r1, ev.id);
      const got = await awaitState(ctx, r1, ev.id, (s) => s.gate?.reached === true, 10_000);
      x.paused = got?.state ?? null; x.pausedAt = Date.now();
      ctx.tl(`leader on replica-1 loaded revision ${got?.state?.gate?.loadedRevision} and is paused holding the lock (lock held: ${got?.state?.l2?.lockHeld})`);
      await sleep(lease * 1000 + 1500, ctx.signal);
      x.afterLease = await cl.state(r1, ev.id);
      ctx.tl(`lease of ${lease} s elapsed: lock held = ${x.afterLease?.l2?.lockHeld}`);
      const b = await cl.read(r2, ev.id);
      x.successor = { status: b.status, body: b.json?.status, ms: b.ms };
      x.afterSuccessor = await cl.state(r2, ev.id);
      ctx.tl(`replica-2 rebuilt the entry (HTTP ${b.status}); L2 revision ${x.afterSuccessor?.l2?.dataRevision}`);
      await cl.release(r1, ev.id); ctx.tl("old leader released from its pause: it now tries to populate and release");
      const a = await readerA;
      x.oldLeader = { status: a.status, body: a.json?.status };
      await sleep(300);
      x.final = await Promise.all([cl.state(r1, ev.id), cl.state(r2, ev.id)]);
      return { results: [a, b], stats: null, wallMs: 0 };
    }, { pk: false });
    ctx.cr.headline = ctx.cr.phases[0];
  },
  invariantsFor(ctx) {
    const x = ctx.cr.extra.c10 ?? {}, ph = ctx.cr.phases[0]; if (!ph || !x.paused) return [I("LEADER_STALLED_HOLDING_LOCK", "Race measured", "a measured phase", "none", "INCONCLUSIVE", SRC.state)];
    const [n1, n2] = Object.keys(ph.perReplica), d1 = ph.perReplica[n1], d2 = ph.perReplica[n2];
    const total = d1.origin.detail + d2.origin.detail;
    return [
      I("LEADER_STALLED_HOLDING_LOCK", "The first leader held the lock while paused", "lock held, L2 not populated", `lock held ${x.paused.l2?.lockHeld}, L2 revision ${x.paused.l2?.dataRevision ?? "none"}, loaded revision ${x.paused.gate?.loadedRevision}`, verdict(x.paused.l2?.lockHeld === true && x.paused.l2?.dataRevision == null), SRC.state),
      I("LEASE_EXPIRED", "The lease expired during the pause", "lock free after lease + 1.5 s", `lock held after ${ctx.params.leaseSeconds + 1.5} s: ${x.afterLease?.l2?.lockHeld}`, verdict(x.afterLease?.l2?.lockHeld === false, !x.afterLease), SRC.state),
      I("SUCCESSOR_REBUILT", "Replica 2 rebuilt the entry", "replica-2 metadata loads = 1; L2 revision 1; HTTP 200", `replica-2 metadata loads ${d2.origin.detail}, lock acquired ${d2.lock.acquired}; L2 revision ${x.afterSuccessor?.l2?.dataRevision}; HTTP ${x.successor?.status}`, verdict(d2.origin.detail === 1 && x.afterSuccessor?.l2?.dataRevision === 1 && x.successor?.status === 200), SRC.counters),
      I("OLD_OWNER_REJECTED", "The old leader's population was rejected", "not_owner +1; accepted 0; lock.ownership.rejected{populate} +1", `not_owner ${d1.fence.rejectedNotOwner}, accepted ${d1.fence.accepted}, ownership.rejected populate ${d1.lock.ownershipRejectedPopulate}`, verdict(d1.fence.rejectedNotOwner === 1 && d1.fence.accepted === 0 && d1.lock.ownershipRejectedPopulate === 1), SRC.counters),
      I("OLD_OWNER_COULD_NOT_RELEASE", "The old leader could not release the successor's lock", "ownership.rejected{release} +1 on replica-1", `ownership.rejected release ${d1.lock.ownershipRejectedRelease}`, verdict(d1.lock.ownershipRejectedRelease === 1), SRC.counters),
      I("BOUNDED_DUPLICATE_LOAD", "Duplicate origin read is bounded", "2 metadata loads in total", `replica-1 ${d1.origin.detail}, replica-2 ${d2.origin.detail} (total ${total})`, verdict(total === 2), SRC.counters),
      I("NO_INVALID_STATE", "No invalid cache state was created", "L2 revision 1; L1 revision 1 on both replicas; lock free", (x.final ?? []).map((s) => `L1 ${s?.l1?.revision ?? "none"} / L2 ${s?.l2?.dataRevision ?? "none"} / lock ${s?.l2?.lockHeld}`).join(" | "), verdict((x.final ?? []).length === 2 && x.final.every((s) => s?.l2?.dataRevision === 1 && s?.l2?.lockHeld === false && (s?.l1?.revision == null || s.l1.revision === 1)) && x.oldLeader?.status === 200), SRC.state),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C11
export const C11 = {
  ...common, id: "C11", key: "missed-invalidation", title: "Missed invalidation", dashboard: "reliability", needReplicas: 2,
  summary: "Replica 2 loses its pub/sub invalidation (simulated at its subscriber) while a change commits. How long does it serve the stale entry? Measured twice: with the anti-entropy sweep ON (expected about its 3 s interval) and with it OFF (bounded by the 15 s L1 TTL).",
  concepts: ["bounded staleness", "pub/sub is not reliable delivery", "anti-entropy sweep", "L1 TTL as the last bound"],
  params: [],
  presetSets: [],
  invariants: meta([
    ["NOTIFICATION_MISSED", "Replica 2 really missed the notification", "pub/sub processed = 0 and dropped-by-lab >= 1 on replica-2"],
    ["STALE_THEN_FRESH_SWEEP_ON", "Sweep ON: stale for a bounded time, then fresh", "stale reads observed; fresh within about the sweep interval"],
    ["FRESH_BY_TTL_SWEEP_OFF", "Sweep OFF: stale until the L1 TTL at most", "fresh within the 15 s TTL (+ margin); reconcile processed = 0"],
    ["HEALTHY_REPLICA_FAST", "The replica that received the message was fresh quickly", "replica-1 fresh within 2 s"],
    ["STALENESS_NOT_ZERO", "The staleness is bounded, not zero", "at least one stale read was served by replica-2"],
  ]),
  sourceFiles: [CACHE_FILES.subscriber, CACHE_FILES.reconciler, CACHE_FILES.l1, CACHE_FILES.relay],
  tests: [`${TESTS}/CacheInvalidationIntegrationTests.java`, `${TESTS}/CaffeineEventCacheTests.java`],
  limitations: [...CACHE_LIMITATIONS, "SIMULATED MESSAGE LOSS: replica-2's subscriber ignores pub/sub messages (CacheLabControls); the outbox, Redis and replica-1 are untouched. The anti-entropy sweep is switched off through a lab-only toggle for the TTL phase and always switched back on.", "Both replicas poll the outbox; when replica-2's own relay happens to deliver the row, replica-2 is invalidated directly and nothing was missed. Those attempts are discarded and repeated (all attempts are listed in the result). Staleness is measured by polling replica-2's public read every 100 ms; the figure is therefore accurate to about 100 ms plus request time. The TTL phase depends on when the entry was written (staleness ends at write + 15 s), so it is reported together with that gap."],
  async prepare(ctx) { ctx.cr.extra.c11 = { phases: [], attempts: [] }; },
  async run(ctx) {
    const cl = ctx.cl, [r1, r2] = cl.active(), x = ctx.cr.extra.c11;
    await cl.strategyAll("FULL");
    // Both replicas run the outbox relay. A row is taken by whichever relay polls first; when replica-2's OWN relay takes it,
    // it invalidates its own L1 directly and nothing was "missed". Such an attempt is recorded and repeated (max 8).
    const attempt = async (sweep) => {
      const ev = await ctx.cacheEvent(`C11 sweep ${sweep ? "on" : "off"}`, 50);
      await cl.reconcile(r2, sweep);
      for (const r of [r1, r2]) await cl.read(r, ev.id);
      const tWarm = Date.now();
      await cl.dropInvalidations(r2, 60);
      const rec = { sweep, event: ev.id, staleReads: 0 };
      const { ph } = await ctx.measure(`missed invalidation, sweep ${sweep ? "ON" : "OFF"}`, { sweep }, async () => {
        const status = await ctx.cancelEvent(ev); const tAck = Date.now();
        rec.cancelStatus = status; rec.warmToCancelMs = tAck - tWarm;
        const results = [];
        let freshAt2 = null, freshAt1 = null;
        const deadline = tAck + 26_000;
        while (Date.now() < deadline && !ctx.stopped && (freshAt2 === null || freshAt1 === null)) {
          const [a, b] = await Promise.all([freshAt1 === null ? cl.read(r1, ev.id) : null, freshAt2 === null ? cl.read(r2, ev.id) : null]);
          const now = Date.now();
          if (a) { results.push(a); if (a.json?.status === "CANCELLED") freshAt1 = now; }
          if (b) { results.push(b); if (b.json?.status === "CANCELLED") freshAt2 = now; else rec.staleReads++; }
          await sleep(100, ctx.signal);
        }
        rec.replica1FreshMs = freshAt1 === null ? null : freshAt1 - tAck;
        rec.replica2FreshMs = freshAt2 === null ? null : freshAt2 - tAck;
        rec.pg = await ctx.deps.pg.eventRevision(ev.id);
        return { results, stats: null, wallMs: 0 };
      }, { pk: false });
      rec.perReplica = ph.perReplica; rec.phase = ph;
      await cl.dropInvalidations(r2, 0); await cl.reconcile(r2, true);
      const r2d = ph.perReplica["replica-2"].invalidation;
      rec.valid = r2d.processedRelay === 0;
      rec.reason = rec.valid ? "invalidation delivered by replica-1's relay; replica-2 received no usable pub/sub message" : "replica-2's own relay delivered the invalidation directly (not a missed notification): attempt discarded";
      return rec;
    };
    for (const sweep of [true, false]) {
      if (ctx.stopped) break;
      let chosen = null;
      for (let n = 1; n <= 8 && !chosen && !ctx.stopped; n++) {
        const rec = await attempt(sweep);
        x.attempts.push({ sweep, attempt: n, valid: rec.valid, replica2FreshMs: rec.replica2FreshMs, reason: rec.reason });
        ctx.tl(`[sweep ${sweep ? "ON" : "OFF"}] attempt ${n}: replica-2 fresh after ${rec.replica2FreshMs} ms (${rec.staleReads} stale read(s)); ${rec.valid ? "valid" : "discarded"}`);
        if (rec.valid) chosen = rec; else ctx.cr.phases.splice(ctx.cr.phases.indexOf(rec.phase), 1);
      }
      if (chosen) { delete chosen.phase; x.phases.push(chosen); }
    }
    ctx.cr.headline = ctx.cr.phases[0];
    ctx.cr.comparison = x.phases.map((p) => ({ label: `sweep ${p.sweep ? "ON" : "OFF"}`, replica1FreshMs: p.replica1FreshMs, replica2StaleForMs: p.replica2FreshMs, staleReads: p.staleReads, warmToCancelMs: p.warmToCancelMs, reconcileProcessed: p.perReplica?.["replica-2"]?.invalidation.processedReconcile, pubsubProcessed: p.perReplica?.["replica-2"]?.invalidation.processedPubsub, droppedByLab: p.perReplica?.["replica-2"]?.invalidation.droppedByLab }));
    ctx.cr.summary = x.phases.map((p) => `sweep ${p.sweep ? "ON" : "OFF"}: replica-2 stale ${p.replica2FreshMs ?? ">26000"} ms`).join("; ") + `; ${x.attempts.filter((a) => !a.valid).length} attempt(s) discarded`;
  },
  invariantsFor(ctx) {
    const ph = ctx.cr.extra.c11?.phases ?? []; const on = ph.find((p) => p.sweep), off = ph.find((p) => !p.sweep);
    if (!on || !off) return [I("NOTIFICATION_MISSED", "Both phases ran", "two phases", `${ph.length}`, "INCONCLUSIVE", SRC.counters)];
    const r2on = on.perReplica["replica-2"], r2off = off.perReplica["replica-2"];
    return [
      I("NOTIFICATION_MISSED", "Replica 2 really missed the notification", "pub/sub processed 0, dropped >= 1", `sweep ON: processed ${r2on.invalidation.processedPubsub}, dropped ${r2on.invalidation.droppedByLab}; sweep OFF: processed ${r2off.invalidation.processedPubsub}, dropped ${r2off.invalidation.droppedByLab}`, verdict(r2on.invalidation.processedPubsub === 0 && r2on.invalidation.droppedByLab >= 1 && r2off.invalidation.processedPubsub === 0 && r2off.invalidation.droppedByLab >= 1), SRC.counters),
      I("STALE_THEN_FRESH_SWEEP_ON", "Sweep ON: stale for a bounded time, then fresh", "fresh within 3 s sweep + margin (6 s)", `replica-2 fresh after ${on.replica2FreshMs} ms with ${on.staleReads} stale read(s); reconcile processed ${r2on.invalidation.processedReconcile}`, verdict(on.replica2FreshMs !== null && on.replica2FreshMs <= 6000 && r2on.invalidation.processedReconcile >= 1, on.replica2FreshMs === null), SRC.http),
      I("FRESH_BY_TTL_SWEEP_OFF", "Sweep OFF: stale until the L1 TTL at most", "fresh at the latest 15 s after the entry was written (+ 2 s margin); reconcile processed 0", `replica-2 fresh after ${off.replica2FreshMs} ms (cancel came ${off.warmToCancelMs} ms after the write, so the TTL ends ~${15000 - off.warmToCancelMs} ms after the cancel); reconcile processed ${r2off.invalidation.processedReconcile}`, verdict(off.replica2FreshMs !== null && off.replica2FreshMs <= Math.max(0, 15000 - off.warmToCancelMs) + 2000 && r2off.invalidation.processedReconcile === 0, off.replica2FreshMs === null), SRC.http),
      I("HEALTHY_REPLICA_FAST", "The replica that received the message was fresh quickly", "replica-1 fresh within 2000 ms", `sweep ON ${on.replica1FreshMs} ms, sweep OFF ${off.replica1FreshMs} ms`, verdict(on.replica1FreshMs !== null && off.replica1FreshMs !== null && on.replica1FreshMs <= 2000 && off.replica1FreshMs <= 2000, on.replica1FreshMs === null || off.replica1FreshMs === null), SRC.http),
      I("STALENESS_NOT_ZERO", "The staleness is bounded, not zero", "stale reads > 0 on replica-2", `sweep ON ${on.staleReads}, sweep OFF ${off.staleReads} stale read(s)`, verdict(on.staleReads > 0 && off.staleReads > 0), SRC.http),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ C12
export const C12 = {
  ...common, dbEvidence: true, id: "C12", key: "cache-penetration", title: "Cache penetration", dashboard: "performance", needReplicas: 1,
  summary: "Reads of event ids that do not exist. The 404 contract must be unchanged, repeated reads of the same unknown id must cost one PostgreSQL load (negative caching), and arbitrarily many distinct unknown ids must not grow Caffeine beyond its bound.",
  concepts: ["cache penetration", "negative caching", "bounded cache growth", "unchanged not-found contract"],
  params: [
    num("uniqueIds", "Distinct unknown ids", 1000, 100, 8000, { unit: "ids", presets: [1000, 7000] }),
    num("repeats", "Repeated reads of one unknown id", 20, 5, 200, { unit: "reads" }),
  ],
  presetSets: [{ label: "1000 ids", params: { uniqueIds: 1000, repeats: 20 } }, { label: "7000 ids (above the 5000 bound)", params: { uniqueIds: 7000, repeats: 20 } }],
  invariants: meta([
    ["NOT_FOUND_CONTRACT", "Unknown ids still answer 404 EVENT_NOT_FOUND", "every response 404 with code EVENT_NOT_FOUND"],
    ["REPEATS_COST_ONE_LOAD", "Repeated reads of one unknown id cost one load", "metadata loads = 1 for N reads; negative hits >= N - 1"],
    ["L1_BOUNDED", "Distinct unknown ids do not grow Caffeine beyond its bound", "L1 size <= 5000"],
    ["L2_GROWTH_BOUNDED", "Distinct unknown ids leave no permanent keys in Redis", "Redis key count after the negative TTL ~ unchanged"],
    ["EXISTING_EVENT_UNAFFECTED", "An existing event is still served", "HTTP 200"],
    ["NEW_EVENT_NOT_MASKED", "A newly created event is not masked by a negative entry", "covered by the integration test (ids are server-generated)"],
    ["DB_EVIDENCE", "Database confirms the origin-load count", "group_events table scans = application origin loads"],
  ]),
  sourceFiles: [CACHE_FILES.orchestrator, CACHE_FILES.l1, CACHE_FILES.populate],
  tests: [`${TESTS}/EventDetailCacheIntegrationTests.java`, `${TESTS}/CaffeineEventCacheTests.java`],
  limitations: [...CACHE_LIMITATIONS, "'A newly created event is not masked by a negative entry' cannot be exercised through the public API (event ids are generated by the server); it is verified by the automated integration test EventDetailCacheIntegrationTests.anUnknownIdIsNegativelyCachedAndTheEventIsVisibleOnceItsCreationIsInvalidated and is reported here as NOT RUN, not as a lab PASS.", "Caffeine's size is read from the replica's /counters (estimatedSize); eviction is asynchronous, so a small overshoot can be observed."],
  async prepare(ctx) { await ctx.cacheEvent("C12 penetration control", 50); },
  async run(ctx) {
    const cl = ctx.cl, r1 = cl.replicas[0], x = (ctx.cr.extra.c12 = {}), ev = ctx.events[0];
    const ids = Array.from({ length: ctx.params.uniqueIds }, () => randomUUID());
    x.redisKeysBefore = await ctx.deps.redis.dbsize();
    const { ph: p1, out: o1 } = await ctx.measure(`${ids.length} distinct unknown ids`, { strategy: "FULL" }, async () => {
      const o = await cl.pool(ids.map((id) => ({ replica: r1, id })), ids.length, 50);
      const c = await cl.counters(r1); x.l1Size = c?.l1Size ?? null;      // right after the burst, before anything expires
      return o;
    });
    x.redisKeysAfter = await ctx.deps.redis.dbsize();
    x.notFound = o1.results.filter((r) => r.status === 404 && r.json?.code === "EVENT_NOT_FOUND").length;
    x.other = o1.results.filter((r) => !(r.status === 404 && r.json?.code === "EVENT_NOT_FOUND")).map((r) => r.status);
    const one = randomUUID();
    const { ph: p2, out: o2 } = await ctx.measure(`${ctx.params.repeats + 1} reads of one unknown id`, {}, async () => {
      const t0 = performance.now(), results = [];
      for (let i = 0; i < ctx.params.repeats + 1; i++) results.push(await cl.read(r1, one));
      return { results, stats: null, wallMs: performance.now() - t0 };
    });
    x.repeatStatuses = o2.results.map((r) => r.status);
    const existing = await cl.read(r1, ev.id); x.existing = existing.status;
    // Negative entries live 10 s (+-20 %) in Redis: after 13 s only keys WITHOUT a TTL remain.
    await sleep(13_000, ctx.signal);
    x.redisKeysSettled = await ctx.deps.redis.dbsize();
    ctx.tl(`Redis keys: ${x.redisKeysBefore} before, ${x.redisKeysAfter} right after ${ids.length} unknown ids, ${x.redisKeysSettled} after the negative TTL`);
    ctx.cr.headline = p1;
  },
  invariantsFor(ctx) {
    const [p1, p2] = ctx.cr.phases, x = ctx.cr.extra.c12 ?? {};
    if (!p2) return [I("NOT_FOUND_CONTRACT", "Penetration measured", "two phases", "incomplete", "INCONCLUSIVE", SRC.counters)];
    const n = ctx.params.repeats + 1;
    return [
      I("NOT_FOUND_CONTRACT", "Unknown ids still answer 404 EVENT_NOT_FOUND", "every response 404 EVENT_NOT_FOUND", `${x.notFound}/${p1.client.requests} as expected; others: ${JSON.stringify(x.other.slice(0, 5))}`, verdict(x.notFound === p1.client.requests && p2.client.byStatus["404"] === n), SRC.http),
      I("REPEATS_COST_ONE_LOAD", "Repeated reads of one unknown id cost one load", `1 metadata load for ${n} reads; negative hits >= ${n - 1}`, `${p2.delta.origin.detail} metadata load(s), negative hits ${p2.delta.negativeHits}, L1 hits ${p2.delta.reads.l1}`, verdict(p2.delta.origin.detail === 1 && p2.delta.negativeHits >= n - 1), SRC.counters),
      I("L1_BOUNDED", "Distinct unknown ids do not grow Caffeine beyond its bound", "L1 size <= 5000 (bound) after the ids", `${ctx.params.uniqueIds} distinct ids sent; Caffeine estimated size ${x.l1Size}`, verdict(x.l1Size !== null && x.l1Size <= 5000, x.l1Size == null), SRC.counters),
      (() => { const grew = x.redisKeysSettled - x.redisKeysBefore; const known = Number.isFinite(grew);
        return I("L2_GROWTH_BOUNDED", "Distinct unknown ids leave no permanent keys in Redis", `Redis key count after the negative TTL within ${Math.max(10, Math.round(ctx.params.uniqueIds * 0.01))} of the start`, `keys: ${x.redisKeysBefore} before, ${x.redisKeysAfter} right after ${ctx.params.uniqueIds} unknown ids, ${x.redisKeysSettled} after the 10 s negative TTL (net +${grew}; DBSIZE also counts unrelated keys)`, verdict(known && grew <= Math.max(10, Math.round(ctx.params.uniqueIds * 0.01)), !known), "Redis inspection (DBSIZE)"); })(),
      I("EXISTING_EVENT_UNAFFECTED", "An existing event is still served", "HTTP 200", `HTTP ${x.existing}`, verdict(x.existing === 200, x.existing == null), SRC.http),
      I("NEW_EVENT_NOT_MASKED", "A newly created event is not masked by a negative entry", "covered by EventDetailCacheIntegrationTests (ids are server-generated, so the public API cannot create an event under a cached unknown id)", "not exercised in this lab run; see the integration test", "NOT RUN", "Automated integration test"),
      dbInvariant([p1, p2]),
    ];
  },
};
