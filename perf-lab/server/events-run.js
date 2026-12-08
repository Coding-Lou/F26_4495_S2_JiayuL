// Run lifecycle of the event-driven experiments (E01-E18). Same state names, event stream and artifact format as the
// cache runs; what differs is the evidence: Kafka records, Debezium envelopes, outbox/inbox rows, per-replica counters.
//
//   PREPARING TEST DATA -> WARMING UP -> RUNNING -> VERIFYING -> PASS | FAIL | INCONCLUSIVE | STOPPED | BLOCKED
//
// A timeout is never PASS: bounded waits that expire are recorded as measurement gaps (INCONCLUSIVE) or FAIL by the
// scenario's own invariants.
import os from "node:os";
import { createContext } from "./lib/context.js";
import { COMMON_LIMITS } from "./lib/params.js";
import { environmentInfo, gitInfo, appVersion, sleep } from "./lib/env.js";
import { overallStatus } from "./lib/verifier.js";
import { makeCacheLab } from "./lib/cachelab.js";
import { stackInfo } from "./lib/stack.js";
import { Blocked } from "./scenarios/common.js";
import { makeKafka } from "./lib/events/kafka.js";
import { makeConnect } from "./lib/events/connect.js";
import { makeCompose } from "./lib/events/compose.js";
import { makeNotif } from "./lib/events/notif.js";
import { makePgx } from "./lib/events/pgx.js";
import { makeProm } from "./lib/events/prom.js";
import { newEventsRecord, cdcState, measureClockOffset } from "./lib/events/helpers.js";
import { retrying, httpProbe, checkReachable, ensureStreaming, describeProblems, recordComponent, STREAMING_NEEDS } from "./lib/events/preflight.js";

const MAX_RUNNING_MS = COMMON_LIMITS.maxDurationSec * 1000 * 4;
const MAX_LOG = 400;

class NotRun extends Error { constructor(reason) { super(reason); this.reason = reason; } }

export function executeEvents({ cfg, deps, artifacts, redactor, run, sc, setState, emit }) {
  return (async () => {
    const t0 = Date.now();
    const load0 = os.loadavg().map((v) => Math.round(v * 100) / 100);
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
    ctx.t0 = t0; ctx.load0 = load0;
    run.ctx = ctx;
    const ed = {
      kafka: makeKafka(cfg), connect: makeConnect(cfg), compose: makeCompose(cfg), notif: makeNotif(cfg), pgx: makePgx(cfg), prom: makeProm(cfg),
      rec: newEventsRecord({ experiment: sc.id, pipelines: sc.pipelines, highlight: sc.highlight, variant: run.params.variant ?? "default" }),
      timeline: [], sources: {},
    };
    ctx.ed = ed;
    ctx.tl = (label) => { ed.timeline.push({ at: new Date().toISOString(), tMs: Date.now() - t0, label }); ctx.log("info", label); };
    ctx.onCleanup(async () => { ed.pgx.close(); });
    let invariants = [], blocked = null, notRun = null, runtimeError = null, timer = null;

    /**
     * A fresh synthetic event created through the real admin API; title prefix ED-; CDC creation record awaited.
     * The creation record is the first proof that the pipeline streams in THIS run: when it does not arrive within the
     * bound, the pipeline is looked at again. Not streaming -> BLOCKED with the exact reason (never a PASS or a hang);
     * streaming but slow -> a measurement gap (the run can then end INCONCLUSIVE at best).
     */
    ctx.edEvent = async (label, capacity = 50, { waitFence = true } = {}) => {
      const ev = await ctx.newEvent({ label, capacity, title: `ED-${run.runId}: ${label}`.slice(0, 160) });
      if (waitFence) {
        const w = await ctx.cl.waitFence(ev.id, 1, { timeoutMs: 45_000 });
        if (w === null) {
          const again = await ensureStreaming(ctx, sc.streaming ?? [], { rounds: 2, pauseMs: 5000, signal: ctx.signal });
          if (!again.ok) throw new Blocked(`the CDC pipeline did not deliver the creation record (revision 1) of "${label}" within 45 s and is not streaming: ${describeProblems(again.problems)}`);
          ctx.gap(`the creation record (revision 1) of "${label}" did not advance the Redis fence within 45 s although the pipeline reports streaming: the host or the Docker VM is too slow for this run`);
        }
        await ctx.cl.evictAll(ev.id);
      }
      return ev;
    };

    try {
      if (sc.implemented === false) throw new NotRun(sc.notRunReason ?? "implemented in the next step");
      // Reachability: direct probes, several rounds, generous timeouts. Slow is not down: a service blocks the run only when
      // every round failed (a loaded laptop answers late, and a single `docker compose exec` ping used to say DOWN).
      const reach = await checkReachable({
        edge: () => httpProbe(`${cfg.apiBase}/healthz`, 10_000),
        keycloak: () => httpProbe(`${cfg.keycloakBase}/realms/${cfg.realm}/.well-known/openid-configuration`, 10_000),
        postgres: async () => {
          const v = ed.prom.scalar(await ed.prom.instant("pgUp"));
          if (v === 1) return { ok: true, detail: "pg_up = 1 (postgres-exporter, as perf_ro)" };
          try { await ed.pgx.currentLsn(90_000); return { ok: true, detail: "psql session as perf_ro answered" }; }
          catch (err) { return { ok: false, detail: `pg_up ${v === null ? "unavailable" : v}; psql: ${String(err.message).slice(0, 80)}` }; }
        },
        redis: async () => {
          const v = ed.prom.scalar(await ed.prom.instant("redisUp"));
          if (v === 1) return { ok: true, detail: "redis_up = 1 (redis-exporter PING)" };
          try {
            const res = await fetch(`${cfg.activityBase}/internal/perf-lab/cache/state/00000000-0000-4000-8000-000000000000`, { headers: { "X-Perf-Lab-Key": cfg.faultKey }, signal: AbortSignal.timeout(10_000) });
            const j = res.ok ? await res.json() : null;
            if (j?.l2 && !j.l2.error) return { ok: true, detail: "the activity replica read Redis (l2 without error)" };
            return { ok: false, detail: `redis_up ${v === null ? "unavailable" : v}; replica L2 read ${j ? "failed" : `HTTP ${res.status}`}` };
          } catch { return { ok: false, detail: `redis_up ${v === null ? "unavailable" : v}; the replica did not answer` }; }
        },
      }, { signal: run.abort.signal });
      ctx.health = Object.fromEntries(Object.entries(reach.services).map(([k, v]) => [k, v.ok ? "UP" : "DOWN"]));
      for (const [k, v] of Object.entries(reach.services)) ctx.log(v.ok ? "info" : "warn", `reachability ${k}: ${v.ok ? "UP" : "DOWN"} (${v.detail}${v.rounds > 1 ? `; ${v.rounds} rounds` : ""})`);
      recordComponent(ed.rec, "postgres", reach.services.postgres.ok ? "running" : "unknown", "postgres-exporter pg_up or a perf_ro psql session");
      recordComponent(ed.rec, "redis", reach.services.redis.ok ? "running" : "unknown", "redis-exporter PING or the replica's own L2 read");
      if (!reach.ok) throw new Blocked(`required service(s) not reachable after ${Math.max(...Object.values(reach.services).map((v) => v.rounds))} probe rounds: ${reach.down.map((d) => `${d} (${reach.services[d].detail})`).join("; ")}. Start the lab stack (scripts/perf-lab-up.sh).`);
      if (!cfg.demoEnvPresent) throw new Blocked("deploy/local-demo/.env.demo is missing; the lab cannot authenticate (run scripts/demo-up.sh once).");
      if (!cfg.faultKey) throw new Blocked("PERF_LAB_KEY is not configured (deploy/perf-lab/.env.perf).");
      const needs = sc.needs ?? [];
      const opts = { signal: run.abort.signal };
      if (needs.includes("kafka") && !(await retrying(async () => ({ ok: await ed.kafka.available(), detail: "no kafka container" }), opts)).ok) throw new Blocked("the Kafka container was not found: run scripts/events-up.sh.");
      if (needs.includes("connect") && !(await retrying(async () => ({ ok: await ed.connect.reachable(), detail: "no answer" }), opts)).ok) throw new Blocked("Kafka Connect REST (127.0.0.1:8183) does not answer: run scripts/events-up.sh.");
      if (needs.includes("notif")) {
        const n = await retrying(async () => { const s = await ed.notif.state(10_000); return { ok: s.status === 200, detail: `HTTP ${s.status || "no connection"}` }; }, opts);
        if (!n.ok) throw new Blocked(`the notification-service lab endpoint did not answer (${n.detail}): start it with scripts/events-up.sh and check NOTIFICATION_PERF_LAB_KEY.`);
      }
      ctx.cl = makeCacheLab(ctx);
      await ctx.cl.init(needs.includes("replicas2") ? 2 : 1);
      if (needs.includes("cdc")) {
        let modes = [];
        const m = await retrying(async () => { modes = await Promise.all(ctx.cl.active().map((r) => cdcState(cfg, r))); return { ok: modes.every((x) => x?.invalidationMode === "CDC"), detail: modes.map((x) => x?.invalidationMode ?? "no answer").join(", ") }; }, opts);
        if (!m.ok) throw new Blocked(`every replica must run in invalidation mode CDC (found: ${modes.map((m) => m?.invalidationMode ?? "no answer").join(", ")}). Run: ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC scripts/events-up.sh`);
      }
      // "Pipeline is really streaming": connector AND slot AND consumer group members, not just a RUNNING status.
      if (sc.streaming?.length) {
        ctx.progress("PREPARING TEST DATA", 0, 1, "Checking that the event pipeline is really streaming");
        const st = await ensureStreaming(ctx, sc.streaming, opts);
        ctx.log(st.ok ? "info" : "warn", `streaming preflight (${sc.streaming.join(", ")}): ${st.ok ? `streaming (attempt ${st.attempts})` : st.detail}`);
        if (!st.ok) throw new Blocked(`the event pipeline is not streaming after ${st.attempts} observation round(s): ${describeProblems(st.problems)}. Needed: ${sc.streaming.map((t) => STREAMING_NEEDS[t]).join("; ")}.`);
      }
      const neutral = await ctx.cl.restoreAll();
      if (neutral.length) ctx.gap(`start of run: ${neutral.join("; ")}`);
      ed.clock = await measureClockOffset(cfg, ctx.cl.replicas[0]);
      ctx.log("info", `run ${run.runId} (${sc.id} ${sc.title}); replicas: ${ctx.cl.active().map((r) => r.name).join(", ")}; clock offset lab-host to activity JVM: ${ed.clock ? `${ed.clock.offsetMs} ms (+-${ed.clock.uncertaintyMs})` : "not measured"}`);

      await sc.prepare(ctx);
      if (ctx.stopped) throw new Error("stopped during preparation");
      setState(run, "WARMING UP");
      if (sc.warmup) await sc.warmup(ctx);
      setState(run, "RUNNING");
      const limitMs = sc.maxRunningMs ?? MAX_RUNNING_MS;
      timer = setTimeout(() => { ctx.gap(`time limit of ${limitMs / 1000} s reached; the experiment was stopped`); run.abort.abort(); }, limitMs);
      try { await sc.run(ctx); }
      catch (err) {
        if (err instanceof Blocked) throw err;
        runtimeError = err;
        ctx.gap(`scenario error: ${redactor.scrub(String(err.message)).slice(0, 240)}`);
        ctx.log("error", `scenario error: ${redactor.scrub(String(err.stack ?? err.message)).slice(0, 400)}`);
      }
      clearTimeout(timer); timer = null;
      // Was the pipeline still streaming at the end? A pipeline that died mid-run can make a failure look like a product
      // defect; the observation is recorded either way, and a pipeline that is NOT streaming at the end is a measurement gap.
      if (sc.streaming?.length && !run.stopRequested) {
        try {
          const end = await ensureStreaming(ctx, sc.streaming, { rounds: 1, signal: ctx.signal });
          if (!end.ok) ctx.gap(`the event pipeline was not streaming at the end of the run (${describeProblems(end.problems)}): a failure of this run may be infrastructure, not product`);
        } catch { /* observation only */ }
      }
      setState(run, "VERIFYING");
      ctx.progress("VERIFYING", 0, 1, "Evaluating invariants against Kafka, PostgreSQL, the replicas' own state and HTTP answers");
      const issues = ctx.cl ? await ctx.cl.restoreAll() : [];
      if (issues.length) ctx.gap(`after the run: ${issues.join("; ")}`);
      invariants = await sc.invariantsFor(ctx);
    } catch (err) {
      if (err instanceof NotRun) { notRun = err.reason; ctx.log("info", `NOT RUN: ${err.reason}`); }
      else if (err instanceof Blocked) { blocked = err.reason; ctx.log("warn", `BLOCKED: ${err.reason}`); }
      else { runtimeError = runtimeError ?? err; ctx.gap(`run error: ${redactor.scrub(String(err.message)).slice(0, 240)}`); ctx.log("error", `run error: ${redactor.scrub(String(err.message)).slice(0, 240)}`); }
    } finally {
      if (timer) clearTimeout(timer);
      try { if (ctx.cl) await ctx.cl.restoreAll(); } catch { /* logged */ }
      for (const fn of ctx.cleanups) { try { await fn(); } catch { /* best effort */ } }
      for (const ev of ctx.events) { try { await ctx.cancelEvent(ev); } catch { /* best effort */ } }
      ctx.destroy();
      const endedAt = new Date();
      let status;
      if (notRun) { status = "NOT RUN"; blocked = notRun; }
      else if (blocked) status = "BLOCKED";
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
  const ed = ctx.ed, rec = ed.rec;
  const startedMs = Date.parse(run.startedAt);
  rec.notes.push(`Load average of the lab host (1, 5, 15 min) at the start of the run: ${(ctx.load0 ?? []).join(", ")}; at the end: ${os.loadavg().map((v) => Math.round(v * 100) / 100).join(", ")}.`);
  if (ed.clock) rec.notes.push(`Clock offset between the lab host and the activity-service JVM: ${ed.clock.offsetMs} ms (+-${ed.clock.uncertaintyMs} ms, best of ${ed.clock.samples} round trips). Lab-host timestamps used for latencies are corrected by it; container-side timestamps (source.ts_ms, Kafka record time, application meters) share one Docker VM clock.`);
  else rec.notes.push("The clock offset between the lab host and the activity-service JVM could not be measured; latencies that need it are reported as not measured.");
  const summaryText = blocked ? `${status === "NOT RUN" ? "NOT RUN" : "BLOCKED"}: ${blocked}`
    : (ed.summary ?? (runtimeError ? `${status}: the run ended with an error before its evidence was complete (${redactor.scrub(String(runtimeError.message)).slice(0, 160)})`
      : ctx.gaps.length ? `${status}: ${ctx.gaps[0]}` : `${status}: no evidence was collected`));
  const kpis = Object.fromEntries(Object.entries(rec.kpis).filter(([, v]) => v !== null));
  return {
    schemaVersion: 1, kind: "events", runId: run.runId,
    scenario: { id: sc.id, key: sc.key, title: sc.title },
    startedAt: run.startedAt, endedAt: endedAt.toISOString(), durationMs: endedAt.getTime() - startedMs,
    status, verdict: blocked ? null : overallStatus(invariants, ctx.gaps),
    blocked: blocked ? { reason: blocked } : null,
    git, app: { version: appVersion(cfg) }, environment: { ...env, stack, loadAverage: { atStart: ctx.load0 ?? null, atEnd: os.loadavg().map((v) => Math.round(v * 100) / 100), note: "1, 5 and 15 minute load averages of the lab host (uptime); the 1-minute value should be below about 8 for a valid measurement" } },
    config: { ...run.params, stopRequested: run.stopRequested },
    events: rec,
    syntheticEvents: ctx.events.map((e) => ({ label: e.label, id: e.id, capacity: e.capacity })),
    http: { total: ctx.stats.total, byStatus: ctx.stats.summary().byStatus ?? {}, infrastructureErrors: ctx.stats.infra },
    latency: null,
    invariants, kpis,
    timeline: ed.timeline,
    observations: rec.notes, samples: [],
    grafana: { from: startedMs - 5000, to: endedAt.getTime() + 15000 },
    limitations: [...new Set([...sc.limitations, ...ctx.limitations])],
    measurementGaps: ctx.gaps, summary: summaryText, log: run.log,
    ...(runtimeError ? { error: redactor.scrub(String(runtimeError.message)).slice(0, 200) } : {}),
  };
}

export { sleep };
