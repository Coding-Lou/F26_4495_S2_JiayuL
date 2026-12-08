// Run lifecycle: one run at a time, a fixed state machine, scenario hooks, sampler, verification, artifacts.
//
//   PREPARING TEST DATA -> WARMING UP -> RUNNING -> VERIFYING -> PASS | FAIL | INCONCLUSIVE | STOPPED | BLOCKED
//
// `stop` aborts traffic generation, restores any fault, and still runs the verification on whatever happened.
import { randomBytes } from "node:crypto";
import { SCENARIOS } from "./scenarios/index.js";
import { validateParams, COMMON_LIMITS } from "./lib/params.js";
import { createContext } from "./lib/context.js";
import { startSampler } from "./lib/sampler.js";
import { takeSnapshot, waitQuiescent, quiescence, commonInvariants, overallStatus, factsOf } from "./lib/verifier.js";
import { environmentInfo, gitInfo, appVersion, serviceHealth, dockerInfo, sleep } from "./lib/env.js";
import { scrape, digest, delta } from "./lib/metrics.js";
import { Blocked } from "./scenarios/common.js";
import { executeCache } from "./cache-run.js";
import { executeEvents } from "./events-run.js";

const TERMINAL = new Set(["PASS", "FAIL", "INCONCLUSIVE", "STOPPED", "BLOCKED", "NOT RUN"]);
const MAX_RUNNING_MS = COMMON_LIMITS.maxDurationSec * 1000;
const MAX_LOG = 400;

const round1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const sumOf = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
const allKnown = (xs) => xs.every((x) => x !== null && x !== undefined);

export function makeRunId(scenarioId, now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${stamp}-${scenarioId.toLowerCase()}-${randomBytes(2).toString("hex")}`;
}

export function createRunner({ cfg, deps, artifacts, redactor }) {
  let current = null;
  const recent = new Map(); // runId -> run (event logs for SSE replay of recently finished runs)

  const active = () => current && !TERMINAL.has(current.state);

  function emit(run, event, data) {
    const seq = ++run.seq;
    const item = { seq, event, data: { ...data, seq } };
    run.events.push(item);
    for (const fn of run.subscribers) { try { fn(item); } catch { /* subscriber gone */ } }
  }

  function setState(run, state) {
    run.state = state;
    emit(run, "state", { state, at: new Date().toISOString() });
  }

  // ------------------------------------------------------------------------------------------ public API

  function start(scenarioId, rawParams) {
    const sc = SCENARIOS[scenarioId];
    if (!sc) return { status: 400, body: { error: "unknown scenario" } };
    if (active()) return { status: 409, body: { error: "a run is already active", runId: current.runId } };
    const v = validateParams(sc, rawParams);
    if (!v.ok) return { status: 400, body: { error: "parameters outside the declared bounds", details: v.errors } };
    const run = {
      runId: makeRunId(sc.id), scenarioId: sc.id, params: v.values, state: "PREPARING TEST DATA", startedAt: new Date().toISOString(),
      seq: 0, events: [], subscribers: new Set(), abort: new AbortController(), stopRequested: false, log: [], progress: null, result: null,
    };
    current = run;
    recent.set(run.runId, run);
    if (recent.size > 6) recent.delete(recent.keys().next().value);
    setState(run, "PREPARING TEST DATA");
    run.done = (sc.kind === "cache" ? executeCache({ cfg, deps, artifacts, redactor, run, sc, setState, emit }) : sc.kind === "events" ? executeEvents({ cfg, deps, artifacts, redactor, run, sc, setState, emit }) : execute(run, sc)).catch((err) => { run.log.push({ level: "error", message: `internal error: ${err.message}` }); });
    return { status: 202, body: { runId: run.runId } };
  }

  function stop(runId) {
    const run = recent.get(runId);
    if (!run) return { status: 404, body: { error: "no such run" } };
    if (TERMINAL.has(run.state)) return { status: 200, body: { runId, state: run.state, note: "run already finished" } };
    run.stopRequested = true;
    run.abort.abort();
    emit(run, "log", { level: "warn", message: "stop requested: traffic stops, the fault mode is restored, then verification runs" });
    return { status: 202, body: { runId, state: run.state } };
  }

  const currentSummary = () => (current && !TERMINAL.has(current.state)
    ? { runId: current.runId, scenario: current.scenarioId, state: current.state, startedAt: current.startedAt, params: current.params, progress: current.progress, stopRequested: current.stopRequested }
    : null);

  /** Subscribe to a run's events from `from` (exclusive). Returns { unsubscribe } or null when unknown. */
  function subscribe(runId, from, send) {
    const run = recent.get(runId);
    if (!run) return null;
    for (const item of run.events) if (item.seq > from) send(item);
    run.subscribers.add(send);
    return { run, unsubscribe: () => run.subscribers.delete(send), finished: TERMINAL.has(run.state) };
  }

  const stateNow = () => (current && !TERMINAL.has(current.state) ? current.state : "IDLE");

  // ---------------------------------------------------------------------------------------------- execution

  async function execute(run, sc) {
    const log = (level, message) => {
      const msg = redactor.scrub(String(message)).slice(0, 400);
      const entry = { t: Date.now() - t0, level, message: msg };
      if (run.log.length < MAX_LOG) run.log.push(entry);
      emit(run, "log", { level, message: msg });
    };
    const t0 = Date.now();
    const hooks = {
      log,
      progress: (phase, done, total, message) => { run.progress = { phase, done, total, message }; emit(run, "progress", { phase, done, total, message }); },
      kpi: (partial) => emit(run, "kpi", partial),
    };
    const ctx = createContext({ cfg, runId: run.runId, params: run.params, deps, signal: run.abort.signal, hooks });
    ctx.t0 = t0;
    run.ctx = ctx;
    let sampler = null, timer = null, pre = null, post = null, quiet = null, blocked = null, runtimeError = null;
    let invariants = [];
    let status = null;
    const phaseAt = {};
    try {
      // ------------------------------------------------------------------------ preflight and preparation
      ctx.health = await serviceHealth(cfg, deps);
      const downs = ["edge", "keycloak", "postgres", "redis"].filter((k) => ctx.health[k] === "DOWN");
      if (downs.length) throw new Blocked(`required service(s) not reachable: ${downs.join(", ")}. Start the lab stack (scripts/perf-lab-up.sh) and check COMPOSE_PROJECT_NAME=${cfg.composeProject}.`);
      if (!cfg.demoEnvPresent) throw new Blocked("deploy/local-demo/.env.demo is missing; the lab cannot authenticate (run scripts/demo-up.sh once).");
      const dk = await dockerInfo();
      if ((run.params.users ?? run.params.virtualUsers ?? 0) > 500) {
        if (dk.memoryGiB !== null && dk.memoryGiB < 6) throw new Blocked(`runs above 500 users need at least 6 GiB of Docker memory (this Docker has ${dk.memoryGiB} GiB); limit recorded, run not started.`);
        if (ctx.health.activity === "DOWN") throw new Blocked("activity-service is not healthy; the 1000-user runs only start when the lab is healthy.");
      }
      ctx.log("info", `run ${run.runId} (${sc.id} ${sc.title}) started on compose project ${cfg.composeProject}`);
      phaseAt.prepare = Date.now();
      await sc.prepare(ctx);
      if (ctx.stopped) throw new Error("stopped during preparation");
      pre = await takeSnapshot(deps, ctx.events);
      if (pre.errors.length) for (const e of pre.errors) ctx.gap(`pre-run snapshot: ${e}`);

      // ------------------------------------------------------------------------------------------- warm up
      setState(run, "WARMING UP");
      if (sc.warmup) await sc.warmup(ctx);
      ctx.metricsPre = digest(await scrape(cfg));
      if (!ctx.metricsPre) ctx.limitation("The activity-service metrics endpoint was not reachable on the loopback port, so application-wide counters (compensations, reclaimed entries, server latency histogram) are N/A.");

      // ---------------------------------------------------------------------------------------------- run
      setState(run, "RUNNING");
      ctx.runStartedAt = Date.now();
      const primary = ctx.events[0]?.id ?? null;
      sampler = startSampler({
        pg: deps.pg, redis: deps.redis, cfg, primaryId: primary, http: sc.id === "S04" ? null : ctx.stats, serverCounters: Boolean(ctx.serverCounters),
        emit: (s) => {
          emit(run, "sample", s);
          emit(run, "kpi", { totalRequests: ctx.stats.total, acceptedAdmissions: sumOf([...ctx.acceptedBy.values()].map((x) => x.size)), rejected: ctx.joins.filter((j) => j.kind === "rejection").length, infrastructureErrors: ctx.stats.infra });
        },
      });
      timer = setTimeout(() => { ctx.gap(`time limit of ${COMMON_LIMITS.maxDurationSec} s reached; traffic was stopped`); run.abort.abort(); }, MAX_RUNNING_MS);
      try { await sc.run(ctx); }
      catch (err) {
        if (err instanceof Blocked) throw err;
        runtimeError = err;
        ctx.gap(`scenario error: ${redactor.scrub(String(err.message)).slice(0, 200)}`);
        ctx.log("error", `scenario error: ${redactor.scrub(String(err.message)).slice(0, 200)}`);
      }
      clearTimeout(timer); timer = null;
      // Whatever happened, the consumer must be normal before the system is judged.
      if (cfg.faultKey) await deps.faults.restore(ctx.log);

      // --------------------------------------------------------------------------------------- verification
      setState(run, "VERIFYING");
      ctx.progress("VERIFYING", 0, 1, "Waiting for the system to become quiescent");
      const q = await waitQuiescent(deps, ctx.events, {
        timeoutMs: run.stopRequested ? 30_000 : (sc.quiesceTimeoutMs ?? 90_000),
        onTick: (qq, ms) => { if (ms > 0 && Math.floor(ms / 1000) % 5 === 0) ctx.progress("VERIFYING", 0, 1, qq.reason ? `waiting: ${qq.reason}` : "quiescent"); },
      });
      post = q.snapshot ?? (await takeSnapshot(deps, ctx.events));
      quiet = quiescence(post);
      ctx.extra.quiescentAfterMs = q.waitedMs;
      if (q.timedOut) ctx.gap(`system did not become quiescent within ${Math.round(q.waitedMs / 1000)} s (${q.reason}); conservation invariants are INCONCLUSIVE`);
      ctx.metricsPost = digest(await scrape(cfg));
      if (post.errors.length) for (const e of post.errors) ctx.gap(`post-run snapshot: ${e}`);
      ctx.mark(quiet.quiescent ? `quiescent after ${(q.waitedMs / 1000).toFixed(1)} s` : `not quiescent: ${quiet.reason}`);

      sc.finalize?.(ctx, { pre, post });
      const accepted = sumOf([...ctx.acceptedBy.values()].map((x) => x.size));
      invariants = [
        ...commonInvariants({ events: ctx.events, post, quiet, fulfilment: ctx.fulfilment, accepted }),
        ...sc.invariantsFor(ctx, { pre, post, quiet }),
      ];
      if (ctx.fulfilment && ctx.fulfilment.unresolved > 0) ctx.gap(`${ctx.fulfilment.unresolved} accepted participant(s) had not reached a terminal state when polling ended`);
    } catch (err) {
      if (err instanceof Blocked) { blocked = err.reason; ctx.log("warn", `BLOCKED: ${err.reason}`); }
      else { runtimeError = runtimeError ?? err; ctx.gap(`run error: ${redactor.scrub(String(err.message)).slice(0, 200)}`); ctx.log("error", `run error: ${redactor.scrub(String(err.message)).slice(0, 200)}`); }
    } finally {
      if (timer) clearTimeout(timer);
      let samples = [];
      try { samples = sampler ? await sampler.stop() : []; } catch { /* keep going */ }
      // Always: fault back to NONE, scenario cleanups, then cancel the run's events (idempotent).
      try { if (cfg.faultKey) await deps.faults.restore(ctx.log); } catch { /* logged inside */ }
      for (const fn of ctx.cleanups) { try { await fn(); } catch { /* best effort */ } }
      for (const ev of ctx.events) { try { await ctx.cancelEvent(ev); } catch { /* best effort */ } }
      ctx.destroy();

      const endedAt = new Date();
      if (blocked) status = "BLOCKED";
      else if (run.stopRequested) status = "STOPPED";
      else status = overallStatus(invariants, ctx.gaps);
      if (!blocked && !invariants.length && !run.stopRequested) status = "INCONCLUSIVE";
      const verdict = blocked ? null : overallStatus(invariants, ctx.gaps);
      const result = await buildResult({ run, sc, ctx, pre, post, quiet, invariants, samples, status, verdict, blocked, endedAt, runtimeError });
      run.result = artifacts.write(result);
      run.progress = null;
      setState(run, status);
      emit(run, "done", { status, result: run.result });
    }
  }

  // ------------------------------------------------------------------------------------------- result assembly

  async function buildResult({ run, sc, ctx, pre, post, quiet, invariants, samples, status, verdict, blocked, endedAt, runtimeError }) {
    const [env, git] = await Promise.all([environmentInfo(cfg), gitInfo(cfg)]);
    const startedMs = Date.parse(run.startedAt);
    const evs = ctx.events.map((e) => {
      const a = pre ? factsOf(pre, e) : null, b = post ? factsOf(post, e) : null;
      const shape = (f) => (f ? { seatsRedis: f.seatsRedis, seatsTaken: f.seatsTaken, confirmed: f.confirmed, failed: f.failed, status: f.status } : null);
      return { label: e.label, id: e.id, capacity: e.capacity, initial: shape(a), final: shape(b) };
    });
    const facts = post ? ctx.events.map((e) => factsOf(post, e)) : [];
    const httpSummary = ctx.override?.http ?? ctx.stats.summary();
    const accDistinct = sumOf([...ctx.acceptedBy.values()].map((x) => x.size));
    const acceptedResponses = ctx.joins.filter((j) => j.kind === "accepted").length;
    const rejected = ctx.joins.filter((j) => j.kind === "rejection").length;
    const confirmed = facts.length && allKnown(facts.map((f) => f.confirmed)) ? sumOf(facts.map((f) => f.confirmed)) : null;
    const capacity = ctx.events.length ? sumOf(ctx.events.map((e) => e.capacity)) : null;
    const seatsLeft = facts.length && allKnown(facts.map((f) => f.seatsRedis)) ? sumOf(facts.map((f) => f.seatsRedis)) : null;
    const adm = ctx.stats.admission();
    const ful = ctx.fulfilment?.ms ?? null;
    const stream = post?.redis?.stream;
    const kpis = {
      totalRequests: httpSummary.total ?? null,
      distinctParticipants: ctx.participants.length || null,
      capacity,
      acceptedAdmissions: ctx.joins.length ? accDistinct : null,
      confirmed,
      rejected: ctx.joins.length ? rejected : null,
      duplicateRequests: ctx.joins.length ? Math.max(0, acceptedResponses - accDistinct) : null,
      duplicateActiveRecords: facts.length && allKnown(facts.map((f) => f.duplicateActive)) ? sumOf(facts.map((f) => f.duplicateActive)) : null,
      oversold: confirmed !== null && capacity !== null && facts.length ? sumOf(facts.map((f) => Math.max(0, (f.confirmed ?? 0) - (f.capacity ?? 0)))) : null,
      remainingInventory: seatsLeft,
      pending: stream && stream.streamPending !== null && post.pg.transient !== null ? stream.streamPending + post.pg.transient : null,
      compensations: ctx.compensations ?? delta(ctx.metricsPre?.compensationApplied ?? null, ctx.metricsPost?.compensationApplied ?? null),
      throughputRps: httpSummary.throughputRps?.avg ?? null,
      p95AdmissionMs: adm?.p95 ?? null,
      p99AdmissionMs: adm?.p99 ?? null,
      p95FulfillmentMs: ful?.p95 ?? null,
    };
    const states = {};
    if (post?.pg?.registrations) {
      for (const r of Object.values(post.pg.registrations)) for (const [k, v] of Object.entries(r.byStatus)) states[k] = (states[k] ?? 0) + v;
      const admittedTotal = post.redis.events ? sumOf(Object.values(post.redis.events).map((x) => x.admitted)) : null;
      const activeTotal = sumOf(Object.values(post.pg.registrations).map((r) => r.activeRows));
      if (admittedTotal !== null && admittedTotal > activeTotal) states.QUEUED = admittedTotal - activeTotal;
      if (ctx.joins.length) states.NOT_REGISTERED = rejected;
    }
    const failedReasons = {};
    if (post?.pg?.registrations) for (const r of Object.values(post.pg.registrations)) for (const [k, v] of Object.entries(r.failedReasons)) failedReasons[k] = (failedReasons[k] ?? 0) + v;
    const o = ctx.override ?? {};
    const merged = { ...kpis, ...(o.kpis ?? {}) };
    if (o.kpis) {
      // Overrides carry measured values for the keys they name; keep verifier-derived values elsewhere.
      for (const k of ["confirmed", "capacity", "oversold", "remainingInventory", "pending", "duplicateActiveRecords", "compensations"]) merged[k] = kpis[k];
    }
    const recovery = ctx.recovery ? { ...ctx.recovery, timeline: ctx.timeline } : null;
    const limitations = [...new Set([...sc.limitations, ...ctx.limitations])];
    const summaryText = blocked ? `BLOCKED: ${blocked}`
      : `${merged.confirmed ?? "N/A"}/${merged.capacity ?? "N/A"} confirmed, ${merged.rejected ?? "N/A"} rejected, admission P95 ${merged.p95AdmissionMs ?? "N/A"} ms`;
    return {
      schemaVersion: 1,
      runId: run.runId,
      scenario: { id: sc.id, key: sc.key, title: sc.title },
      startedAt: run.startedAt,
      endedAt: endedAt.toISOString(),
      durationMs: endedAt.getTime() - startedMs,
      status,
      verdict,
      blocked: blocked ? { reason: blocked } : null,
      git,
      app: { version: appVersion(cfg) },
      environment: env,
      config: { ...run.params, effectiveLimits: { maxUsers: COMMON_LIMITS.maxUsers, maxDurationSec: COMMON_LIMITS.maxDurationSec, trackedParticipantsMax: 100, fulfilmentPollIntervalMs: ctx.trackInterval, quiescenceTimeoutMs: sc.quiesceTimeoutMs ?? 90_000 }, stopRequested: run.stopRequested },
      events: evs,
      http: {
        ...httpSummary,
        // The release spread is only meaningful for a synchronised burst; elsewhere it is not measured (null).
        observedConcurrency: ctx.extra.burst
          ? { peakInFlight: ctx.extra.burst.peakInFlight, burstSpreadMs: ctx.extra.burst.spreadMs, burstRequests: ctx.extra.burst.requests }
          : { peakInFlight: httpSummary.observedConcurrency?.peakInFlight ?? null, burstSpreadMs: null },
        ...(o.http ?? {}),
      },
      latency: o.latency ?? { admissionMs: adm ? { p50: adm.p50, p95: adm.p95, p99: adm.p99, max: adm.max } : null, fulfillmentMs: ful ? { p50: ful.p50, p95: ful.p95, p99: ful.p99, max: ful.max } : null },
      fulfilment: ctx.fulfilment,
      registrations: { states, failedReasons },
      snapshots: { pre, post },
      invariants,
      kpis: merged,
      recovery,
      observations: ctx.observations,
      samples,
      grafana: { from: startedMs, to: endedAt.getTime() },
      limitations,
      measurementGaps: ctx.gaps,
      summary: summaryText,
      log: run.log,
      ...(runtimeError ? { error: redactor.scrub(String(runtimeError.message)).slice(0, 200) } : {}),
    };
  }

  return { start, stop, subscribe, currentSummary, stateNow, active, recentRun: (id) => recent.get(id) ?? null };
}
