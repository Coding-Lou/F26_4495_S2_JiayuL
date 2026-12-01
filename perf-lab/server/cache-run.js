// Run lifecycle of the "Cache Performance and Consistency" scenarios (C01-C12). The state names, event stream and
// artifact format are the ones of the registration scenarios; what differs is what is verified: instead of
// registration inventory the verifier compares per-replica counter DELTAS, the replicas' own L1/L2/fence state,
// PostgreSQL (revision, index-scan statistics) and the HTTP answers.
//
//   PREPARING TEST DATA -> WARMING UP -> RUNNING -> VERIFYING -> PASS | FAIL | INCONCLUSIVE | STOPPED | BLOCKED
import { createContext } from "./lib/context.js";
import { COMMON_LIMITS } from "./lib/params.js";
import { environmentInfo, gitInfo, appVersion, serviceHealth, sleep } from "./lib/env.js";
import { overallStatus } from "./lib/verifier.js";
import { aggregate, hitRatio, dbEvidence, makeCacheLab, median, range } from "./lib/cachelab.js";
import { stackInfo } from "./lib/stack.js";
import { summarize } from "./lib/stats.js";
import { Blocked } from "./scenarios/common.js";

const MAX_RUNNING_MS = COMMON_LIMITS.maxDurationSec * 1000 * 2; // cache runs (C09) may exceed the 300 s of the registration runs
const MAX_LOG = 400;

/** Client-side summary of one measured set of reads. */
export function clientSummary({ results, stats, wallMs }) {
  const answered = results.filter((r) => !r.error && r.status !== 0);
  const by = {};
  for (const r of results) { const k = r.error ? r.error : String(r.status); by[k] = (by[k] ?? 0) + 1; }
  const infra = results.filter((r) => r.error || r.status === 0 || r.status >= 500).length;
  const lat = summarize(answered.map((r) => r.ms));
  return {
    requests: results.length, byStatus: by, infrastructureErrors: infra,
    latencyMs: lat ? { p50: lat.p50, p95: lat.p95, p99: lat.p99, max: lat.max, min: lat.min, mean: lat.mean, count: lat.count } : null,
    throughputRps: wallMs > 0 ? Math.round((results.length / (wallMs / 1000)) * 10) / 10 : null,
    wallMs,
    peakInFlight: stats?.peakInFlight ?? null,
  };
}

export function cacheKpis(ph) {
  if (!ph) return {};
  const d = ph.delta;
  return {
    totalReads: d.reads.total,
    hitRatioPct: hitRatio(d),
    l0Hits: d.layers.l0.hit,
    l1Hits: d.reads.l1,
    l2Hits: d.reads.l2,
    originLoads: d.origin.detail,
    singleFlightLeaders: d.singleFlight.localLeaders,
    distributedLeaders: d.singleFlight.distributedLeaders,
    coalescedRequests: d.reads.coalesced,
    lockAcquisitions: d.lock.acquired,
    fenceRejections: d.fence.rejectedTotal,
    readP95Ms: ph.client?.latencyMs?.p95 ?? null,
    readP99Ms: ph.client?.latencyMs?.p99 ?? null,
  };
}

export function executeCache({ cfg, deps, artifacts, redactor, run, sc, setState, emit }) {
  return (async () => {
    const t0 = Date.now();
    const log = (level, message) => {
      const msg = redactor.scrub(String(message)).slice(0, 400);
      if (run.log.length < MAX_LOG) run.log.push({ t: Date.now() - t0, level, message: msg });
      emit(run, "log", { level, message: msg });
    };
    const hooks = {
      log,
      progress: (phase, done, total, message) => { run.progress = { phase, done, total, message }; emit(run, "progress", { phase, done, total, message }); },
      kpi: (partial) => emit(run, "kpi", partial),
    };
    const ctx = createContext({ cfg, runId: run.runId, params: run.params, deps, signal: run.abort.signal, hooks });
    ctx.t0 = t0;
    run.ctx = ctx;
    ctx.cr = { phases: [], timeline: [], comparison: null, runs: null, extra: {}, headline: null, notes: [], http: { requests: 0, byStatus: {}, infrastructureErrors: 0 } };
    let invariants = [], blocked = null, runtimeError = null, timer = null, ticker = null, liveBase = null;
    let startedRunning = null;

    {
      const newEvent = ctx.newEvent, cancelEvent = ctx.cancelEvent;
      ctx.newEvent = async (o) => { const r = await newEvent(o); ctx.cl?.touch(); return r; };
      ctx.cancelEvent = async (e) => { const r = await cancelEvent(e); ctx.cl?.touch(); return r; };
    }
    ctx.tl = (label) => { ctx.cr.timeline.push({ at: new Date().toISOString(), tMs: Date.now() - t0, label }); ctx.log("info", label); };
    ctx.addHttp = (c) => {
      ctx.cr.http.requests += c.requests;
      for (const [k, v] of Object.entries(c.byStatus)) ctx.cr.http.byStatus[k] = (ctx.cr.http.byStatus[k] ?? 0) + v;
      ctx.cr.http.infrastructureErrors += c.infrastructureErrors;
    };
    /** Runs `fn` between two counter snapshots (and two settled index-scan reads). fn may return { results, stats, wallMs }. */
    ctx.measure = async (label, meta, fn, { pk = true } = {}) => {
      const a = await ctx.cl.snapshot({ pk });
      const startedAt = new Date().toISOString();
      const out = await fn();
      const endedAt = new Date().toISOString();
      const b = await ctx.cl.snapshot({ pk });
      const d = ctx.cl.delta(a, b);
      const client = out?.results ? clientSummary(out) : null;
      if (client) ctx.addHttp(client);
      const ph = { label, ...meta, startedAt, endedAt, delta: d.total, perReplica: d.per, dbScans: d.pk, db: dbEvidence(d.pk, d.total.origin.total, { windowSec: d.pkWindowSec ?? 0, bgRate: ctx.cl.backgroundRate() }), pkWindowSec: d.pkWindowSec, l1Size: d.l1Size, client };
      if (!pk) { ph.dbScans = null; ph.db = null; }
      ctx.cr.phases.push(ph);
      ctx.log("info", `phase "${label}": ${d.total.reads.total} logical reads, ${d.total.origin.detail} metadata loads${d.pk !== null ? `, ${d.pk} group_events table scans` : ""}`);
      return { ph, out };
    };
    /** A fresh event: created through the admin API, its creation invalidation delivered, every cache entry removed. */
    ctx.cacheEvent = async (label, capacity = 50) => {
      const ev = await ctx.newEvent({ label, capacity });
      const waited = await ctx.cl.waitFence(ev.id, 1, { timeoutMs: 8000 });
      if (waited === null) ctx.gap(`the creation invalidation (revision 1) of "${label}" was not seen in Redis within 8 s`);
      await ctx.cl.evictAll(ev.id);
      return ev;
    };

    try {
      ctx.health = await serviceHealth(cfg, deps);
      const downs = ["edge", "keycloak", "postgres", "redis"].filter((k) => ctx.health[k] === "DOWN");
      if (downs.length) throw new Blocked(`required service(s) not reachable: ${downs.join(", ")}. Start the lab stack (scripts/perf-lab-up.sh) and check COMPOSE_PROJECT_NAME=${cfg.composeProject}.`);
      if (!cfg.demoEnvPresent) throw new Blocked("deploy/local-demo/.env.demo is missing; the lab cannot authenticate (run scripts/demo-up.sh once).");
      if (sc.needReplicas === 0) { ctx.cl = null; ctx.log("info", `run ${run.runId} (${sc.id} ${sc.title}); no replica needed`); }
      else {
        ctx.cl = makeCacheLab(ctx);
        await ctx.cl.init(sc.needReplicas ?? 1);
        if ((sc.needReplicas ?? 1) < 2 && run.params.instances === 2) await ctx.cl.init(2);
        ctx.log("info", `run ${run.runId} (${sc.id} ${sc.title}); replicas reachable: ${ctx.cl.active().map((r) => r.name).join(", ")}`);
        const neutral = await ctx.cl.restoreAll();
        if (neutral.length) ctx.gap(`start of run: ${neutral.join("; ")}`);
      }

      await sc.prepare(ctx);
      if (ctx.stopped) throw new Error("stopped during preparation");
      if (sc.dbEvidence && ctx.cl) { ctx.progress("PREPARING TEST DATA", 0, 1, "Calibrating the database's background table-scan rate"); const rate = await ctx.cl.calibrateBackground(); if (rate === null) ctx.gap("the background table-scan rate of PostgreSQL could not be calibrated; the database cross-check is not evaluated"); }

      setState(run, "WARMING UP");
      if (sc.warmup) await sc.warmup(ctx);

      setState(run, "RUNNING");
      startedRunning = Date.now();
      liveBase = ctx.cl ? await ctx.cl.snapshot({ pk: false }) : null;
      if (liveBase) ticker = setInterval(async () => {
        try {
          const now = await ctx.cl.snapshot({ pk: false });
          const d = ctx.cl.delta(liveBase, now).total;
          emit(run, "kpi", { cacheLive: { at: new Date().toISOString(), reads: d.reads, layers: d.layers, origin: d.origin, singleFlight: d.singleFlight, lock: d.lock, fence: d.fence } });
        } catch { /* a missed live tick is not an error */ }
      }, 1500);
      timer = setTimeout(() => { ctx.gap(`time limit of ${MAX_RUNNING_MS / 1000} s reached; traffic was stopped`); run.abort.abort(); }, MAX_RUNNING_MS);
      try { await sc.run(ctx); }
      catch (err) {
        if (err instanceof Blocked) throw err;
        runtimeError = err;
        ctx.gap(`scenario error: ${redactor.scrub(String(err.message)).slice(0, 240)}`);
        ctx.log("error", `scenario error: ${redactor.scrub(String(err.stack ?? err.message)).slice(0, 400)}`);
      }
      clearTimeout(timer); timer = null;
      clearInterval(ticker); ticker = null;

      setState(run, "VERIFYING");
      ctx.progress("VERIFYING", 0, 1, "Evaluating invariants against the counters, replica state, PostgreSQL and HTTP answers");
      // Restore first, so verification never depends on a fault still being active.
      const issues = ctx.cl ? await ctx.cl.restoreAll() : [];
      if (issues.length) ctx.gap(`after the run: ${issues.join("; ")}`);
      invariants = await sc.invariantsFor(ctx);
    } catch (err) {
      if (err instanceof Blocked) { blocked = err.reason; ctx.log("warn", `BLOCKED: ${err.reason}`); }
      else { runtimeError = runtimeError ?? err; ctx.gap(`run error: ${redactor.scrub(String(err.message)).slice(0, 240)}`); ctx.log("error", `run error: ${redactor.scrub(String(err.message)).slice(0, 240)}`); }
    } finally {
      if (timer) clearTimeout(timer);
      if (ticker) clearInterval(ticker);
      try { if (ctx.cl) await ctx.cl.restoreAll(); } catch { /* logged */ }
      for (const fn of ctx.cleanups) { try { await fn(); } catch { /* best effort */ } }
      for (const ev of ctx.events) { try { await ctx.cancelEvent(ev); } catch { /* best effort */ } }
      ctx.destroy();

      const endedAt = new Date();
      let status;
      if (blocked) status = "BLOCKED";
      else if (run.stopRequested) status = "STOPPED";
      else status = overallStatus(invariants, ctx.gaps);
      if (!blocked && !invariants.length && !run.stopRequested) status = "INCONCLUSIVE";
      const result = await buildResult({ cfg, run, sc, ctx, invariants, status, blocked, endedAt, runtimeError, redactor });
      run.result = artifacts.write(result);
      run.progress = null;
      setState(run, status);
      emit(run, "done", { status, result: run.result });
    }
  })();
}

async function buildResult({ cfg, run, sc, ctx, invariants, status, blocked, endedAt, runtimeError, redactor }) {
  const [env, git, stack] = await Promise.all([environmentInfo(cfg), gitInfo(cfg), stackInfo(cfg).catch(() => null)]);
  const cr = ctx.cr;
  const head = cr.headline ?? cr.phases[cr.phases.length - 1] ?? null;
  const kpis = cacheKpis(head);
  const lat = head?.client?.latencyMs ?? null;
  const total = cr.http.requests;
  const summaryText = blocked ? `BLOCKED: ${blocked}` : (cr.summary ?? (head ? `${kpis.totalReads} reads, ${kpis.originLoads} metadata load(s), hit ratio ${kpis.hitRatioPct ?? "N/A"} %` : "no measured phase"));
  const startedMs = Date.parse(run.startedAt);
  return {
    schemaVersion: 1,
    kind: "cache",
    runId: run.runId,
    scenario: { id: sc.id, key: sc.key, title: sc.title },
    startedAt: run.startedAt,
    endedAt: endedAt.toISOString(),
    durationMs: endedAt.getTime() - startedMs,
    status,
    verdict: blocked ? null : overallStatus(invariants, ctx.gaps),
    blocked: blocked ? { reason: blocked } : null,
    git,
    app: { version: appVersion(cfg) },
    environment: { ...env, stack },
    config: { ...run.params, stopRequested: run.stopRequested },
    events: ctx.events.map((e) => ({ label: e.label, id: e.id, capacity: e.capacity })),
    http: { total, byStatus: cr.http.byStatus, infrastructureErrors: cr.http.infrastructureErrors, businessRejections: {}, throughputRps: head?.client?.throughputRps != null ? { avg: head.client.throughputRps, peak: null } : null,
      observedConcurrency: { peakInFlight: head?.client?.peakInFlight ?? null, burstSpreadMs: head?.burstSpreadMs ?? null } },
    latency: { readMs: lat ? { p50: lat.p50, p95: lat.p95, p99: lat.p99, max: lat.max } : null },
    invariants,
    kpis,
    cache: {
      replicas: ctx.cl ? ctx.cl.replicas.map((r) => ({ name: r.name, url: r.url, up: r.up, instance: r.instance })) : [],
      headline: head ? head.label : null,
      phases: cr.phases,
      comparison: cr.comparison,
      runs: cr.runs,
      timeline: cr.timeline,
      extra: cr.extra,
      notes: cr.notes,
    },
    observations: cr.notes,
    samples: [],
    grafana: { from: startedMs - 5000, to: endedAt.getTime() + 15000 },
    limitations: [...new Set([...sc.limitations, ...ctx.limitations])],
    measurementGaps: ctx.gaps,
    summary: summaryText,
    log: run.log,
    ...(runtimeError ? { error: redactor.scrub(String(runtimeError.message)).slice(0, 200) } : {}),
  };
}

export { median, range, sleep, aggregate };
