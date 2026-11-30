import { mkdirSync, writeFileSync, rmSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { num } from "../lib/params.js";
import { inv, SRC, factsOf } from "../lib/verifier.js";
import { compose } from "../lib/env.js";
import { latencyQuantilesMs, delta } from "../lib/metrics.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, Blocked } from "./common.js";

const PLAN = "s04-plan.json";

export default {
  id: "S04",
  key: "high-concurrency",
  title: "High concurrency (k6)",
  summary: "k6 drives a ramping arrival rate of joins from many distinct users across several events, from prepared tokens. Reports throughput, admission latency, status distribution and infrastructure error rate; the orchestrator then verifies correctness and measures fulfilment latency from the server histogram.",
  concepts: ["k6 arrival-rate executor", "Prometheus remote write", "throughput vs latency", "fulfilment backlog (consumer poll cycle)"],
  warnLargeAt: 500,
  params: [
    num("virtualUsers", "Virtual users (distinct accounts, VU ceiling)", 200, 10, 1000, { unit: "users", presets: [100, 200, 500, 1000] }),
    num("events", "Events", 2, 1, 10, { unit: "events" }),
    num("capacityPerEvent", "Seats per event", 200, 1, 1000, { unit: "seats" }),
    num("rampSec", "Ramp-up", 10, 0, 60, { unit: "s" }),
    num("durationSec", "Hold duration", 30, 5, 240, { unit: "s" }),
    num("arrivalRate", "Target arrival rate (0 = auto)", 0, 0, 2000, { unit: "req/s", presets: [0, 50, 100, 250] }),
  ],
  presetSets: [
    { label: "100 users, 2 events, auto rate", params: { virtualUsers: 100, events: 2, capacityPerEvent: 100, rampSec: 5, durationSec: 20, arrivalRate: 0 } },
    { label: "200 users, 2 events, auto rate", params: { virtualUsers: 200, events: 2, capacityPerEvent: 200, rampSec: 10, durationSec: 30, arrivalRate: 0 } },
    { label: "500 users, 4 events", params: { virtualUsers: 500, events: 4, capacityPerEvent: 500, rampSec: 15, durationSec: 60, arrivalRate: 0 } },
    { label: "1000 users, 4 events", params: { virtualUsers: 1000, events: 4, capacityPerEvent: 1000, rampSec: 20, durationSec: 90, arrivalRate: 0 } },
  ],
  crossCheck: (v) => (v.rampSec + v.durationSec > 240 ? ["rampSec + durationSec must be at most 240 s (access tokens live 300 s)"] : []),
  invariants: [
    { id: "NO_OVERSELLING", name: "No overselling", expected: "confirmed <= capacity for every event" },
    { id: "NO_DUPLICATE_ACTIVE", name: "No duplicate active registrations", expected: "0" },
    { id: "ACCEPTED_NOT_LOST", name: "No accepted request lost", expected: "accepted participants = participants with a row (bounded by uncertain outcomes)" },
    { id: "INVENTORY_REDIS", name: "Redis inventory converged", expected: "seatsRedis + confirmed = capacity" },
    { id: "INVENTORY_PG", name: "PostgreSQL inventory converged", expected: "seats_taken = confirmed" },
  ],
  sourceFiles: [SOURCE_FILES.admission, SOURCE_FILES.consumer, "perf-lab/k6/s04.js"],
  tests: ["perf-lab/k6/s04.js"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "k6 runs in a Docker container on the same machine as the system under test; its latency figures are client-side time-to-response through the edge proxy.",
    "Fulfilment latency here is the server-side Micrometer histogram groupevent_registration_latency_seconds (admission to committed registration, application-wide delta over the run, bucket-interpolated); it is an estimate and records CONFIRMED registrations only.",
    "Fulfilment is bounded by the consumer poll cycle (one poll per second, batch of 10): when admissions arrive faster than about 10 per second a backlog builds and the run waits for it to drain before verification.",
    "Access tokens live 300 s, so ramp + hold is capped at 240 s. Requests beyond one per user and event are duplicate joins (idempotent answers) and are reported separately.",
    "The live time series shows the server's own groupevent_admission_total deltas (k6 does not stream to the orchestrator); k6 also remote-writes to Prometheus for the Grafana dashboard.",
  ],

  async prepare(ctx) {
    const svc = await compose(ctx.cfg, ["--profile", "k6", "config", "--services"], { timeoutMs: 20_000 });
    if (!ctx.cfg.overlayPresent || svc.code !== 0 || !svc.stdout.split("\n").map((s) => s.trim()).includes("k6")) {
      throw new Blocked("k6 is not available: the lab overlay (deploy/perf-lab/docker-compose.perf.yml) does not define the k6 compose service, or Docker Compose could not read it.");
    }
    ctx.serverCounters = true;
    await ctx.provisionUsers(ctx.params.virtualUsers);
    for (let i = 0; i < ctx.params.events; i++) await ctx.newEvent({ label: `S04 load ${i + 1}/${ctx.params.events}`, capacity: ctx.params.capacityPerEvent });
  },

  async warmup(ctx) {
    await ctx.fetchParticipants(ctx.params.virtualUsers);
    const p = ctx.params;
    const pairs = p.virtualUsers * p.events;
    const auto = Math.max(1, Math.ceil(pairs / (p.rampSec / 2 + p.durationSec)));
    ctx.extra.rate = p.arrivalRate > 0 ? p.arrivalRate : auto;
    ctx.mark(`plan: ${p.virtualUsers} users x ${p.events} events = ${pairs} first joins; target ${ctx.extra.rate} req/s`);
    const dir = ctx.cfg.k6TokenDir;
    mkdirSync(dir, { recursive: true });
    ctx.extra.planPath = join(dir, PLAN);
    writeFileSync(ctx.extra.planPath, JSON.stringify({ tokens: ctx.participants.map((x) => x.token), events: ctx.events.map((e) => e.id) }), { mode: 0o600 });
    chmodSync(ctx.extra.planPath, 0o600);
    ctx.onCleanup(() => { try { rmSync(ctx.extra.planPath, { force: true }); } catch { /* best effort */ } });
  },

  async run(ctx) {
    const p = ctx.params;
    const rate = ctx.extra.rate;
    const age = Date.now() - (ctx.tokensFetchedAt ?? Date.now());
    if (age + (p.rampSec + p.durationSec + 20) * 1000 > 280_000) ctx.gap("access tokens may expire before the run ends (token fetch took long); late requests could be answered 401");
    const maxVus = Math.min(1000, Math.max(10, p.virtualUsers));
    const args = ["--profile", "k6", "run", "--rm", "-T",
      "-e", `RATE=${rate}`, "-e", `RAMP_S=${p.rampSec}`, "-e", `DURATION_S=${p.durationSec}`, "-e", `MAX_VUS=${maxVus}`,
      "-e", `PLAN_FILE=/results/.k6/${PLAN}`, "k6", "run"];
    if (ctx.health?.prometheus === "UP") args.push("-o", "experimental-prometheus-rw", "--tag", `testid=${ctx.runId}`);
    else ctx.limitation("Prometheus was not reachable at run start, so k6 did not remote-write its metrics to it (Grafana k6 panels stay empty for this run).");
    args.push("/scripts/s04.js");
    ctx.mark(`k6 started (${rate} req/s, ramp ${p.rampSec}s, hold ${p.durationSec}s)`);
    const timeoutMs = (p.rampSec + p.durationSec + 90) * 1000;
    const r = await compose(ctx.cfg, args, { timeoutMs, signal: ctx.signal });
    ctx.mark("k6 finished");
    const m = r.stdout.match(/@@K6SUMMARY@@(\{.*\})/);
    if (!m) {
      ctx.gap(`k6 produced no summary (exit ${r.code}${r.timedOut ? ", timed out" : ""}): ${r.stderr.split("\n").slice(-3).join(" | ").slice(0, 240)}`);
      return;
    }
    try { ctx.extra.k6 = JSON.parse(m[1]); } catch { ctx.gap("k6 summary could not be parsed"); }
  },

  finalize(ctx, { post }) {
    const k = ctx.extra.k6;
    if (!k) return;
    const c = k.counters;
    const rejected = c.rejected_full + c.rejected_other;
    const dup = k.duplicates;
    const pre = ctx.metricsPre, postM = ctx.metricsPost;
    const server = latencyQuantilesMs(pre, postM);
    if (!server) ctx.gap("server-side fulfilment histogram unavailable (activity-service metrics endpoint not reachable)");
    const infraTotal = c.infra + dup.infra;
    const total = k.http_reqs.count;
    ctx.override = {
      http: {
        total, byStatus: { "accepted (202/200)": c.accepted + dup.accepted, "409 rejection": rejected + dup.rejected, "5xx/timeout": infraTotal, "other 4xx": c.unexpected },
        businessRejections: { FULL: c.rejected_full, ...(c.rejected_other ? { OTHER: c.rejected_other } : {}), ...(dup.rejected ? { REPEATED_AFTER_REJECTION_OR_FULL: dup.rejected } : {}) },
        infrastructureErrors: infraTotal, unexpectedClientErrors: c.unexpected,
        throughputRps: k.http_reqs.rate === null ? null : { avg: Math.round(k.http_reqs.rate * 10) / 10, peak: null },
        observedConcurrency: { peakInFlight: k.vus_max, burstSpreadMs: null },
        droppedIterations: k.dropped_iterations,
      },
      latency: {
        admissionMs: k.http_req_duration.p50 === null ? null : { p50: round(k.http_req_duration.p50), p95: round(k.http_req_duration.p95), p99: round(k.http_req_duration.p99), max: round(k.http_req_duration.max) },
        fulfillmentMs: server ? { p50: server.p50, p95: server.p95, p99: server.p99, max: null } : null,
      },
      kpis: {
        totalRequests: total, distinctParticipants: ctx.params.virtualUsers, acceptedAdmissions: c.accepted, rejected,
        duplicateRequests: dup.accepted, throughputRps: k.http_reqs.rate === null ? null : round(k.http_reqs.rate),
        p95AdmissionMs: round(k.http_req_duration.p95), p99AdmissionMs: round(k.http_req_duration.p99), p95FulfillmentMs: server?.p95 ?? null,
        infrastructureErrorRatePct: total ? Math.round((infraTotal / total) * 10000) / 100 : null,
      },
    };
    if (server && (server.p95 >= 30000 || server.p99 >= 30000)) ctx.observe("server fulfilment percentiles of 30000 ms sit at the largest finite histogram bucket (30 s): the true value is at least that (backlog behind a consumer that fulfils about 10 registrations per second)");
    if (k.dropped_iterations > 0) ctx.observe(`k6 dropped ${k.dropped_iterations} iterations (all VUs busy): the generator, not the server, was the bottleneck for those`);
    ctx.observe(`${c.accepted} first joins accepted, ${rejected} rejected (409), ${infraTotal} infrastructure errors, ${c.unexpected} unexpected 4xx; ${dup.accepted + dup.rejected + dup.infra} duplicate joins`);
  },

  invariantsFor(ctx, { post, quiet }) {
    const k = ctx.extra.k6;
    const t = at();
    if (!k) return [inv("K6_SUMMARY", "k6 summary collected", "k6 exits with a summary", "no summary", "INCONCLUSIVE", SRC.http, t)];
    if (quiet?.quiescent !== true) return [inv("ACCEPTED_NOT_LOST", "No accepted request lost", "accepted participants = participants with a row", `not evaluated: system not quiescent (${quiet?.reason})`, "INCONCLUSIVE", SRC.pg, t)];
    let bad = 0, unknown = 0;
    const lines = [];
    ctx.events.forEach((e, i) => {
      const f = factsOf(post, e);
      const acc = k.acceptedByEvent[i], unc = k.infraByEvent[i];
      if (f.distinctParticipants === null) { unknown++; return; }
      const ok = f.distinctParticipants >= acc && f.distinctParticipants <= acc + unc;
      if (!ok) bad++;
      lines.push(`${e.label}: accepted ${acc}, with a row ${f.distinctParticipants}${unc ? `, uncertain ${unc}` : ""}`);
    });
    const obs = lines.length > 4 ? `${lines.slice(0, 3).join("; ")}; ... (${lines.length} events)` : lines.join("; ");
    return [inv("ACCEPTED_NOT_LOST", "No accepted request lost", "accepted participants = participants with a row (uncertain 5xx/timeouts may add rows)", obs, bad ? "FAIL" : unknown ? "INCONCLUSIVE" : "PASS", SRC.pg, t)];
  },
  quiesceTimeoutMs: 240_000,
};

const round = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
