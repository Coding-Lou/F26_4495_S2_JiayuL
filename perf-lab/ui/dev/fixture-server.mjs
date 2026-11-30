// DEV FIXTURE SERVER: for developing the Performance Lab UI only.
//
// It serves perf-lab/ui plus an API with the same shape as the orchestrator, but EVERYTHING it returns is
// invented sample data. It never talks to Docker, Redis, PostgreSQL or Keycloak, never writes a file (history
// lives in memory only and is never copied into perf-lab/results or perf-lab/recorded), and every response
// is watermarked:  /api/health reports  fixture: true  (the UI then shows a permanent "DEV FIXTURE: NOT MEASURED"
// banner), every result carries fixture: true and "DEV FIXTURE: not measured" in its environment.
//
//   node perf-lab/ui/dev/fixture-server.mjs            (default 127.0.0.1:8098, env FIXTURE_PORT)
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, normalize, extname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { renderReportHtml } from "../report-export.mjs";

const UI = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOST = "127.0.0.1";
const PORT = Number(process.env.FIXTURE_PORT || 8098);
const WM = "DEV FIXTURE: not measured";
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png" };

const P = (name, label, def, min, max, unit, extra = {}) => ({ name, label, type: "int", default: def, min, max, step: 1, unit, ...extra });
const INV = {
  noOversell: { id: "no-oversell", name: "Confirmed registrations never exceed capacity", expected: "confirmed <= capacity" },
  noDup: { id: "no-duplicate", name: "No duplicate active registrations", expected: "0 duplicate active rows" },
  terminal: { id: "terminal", name: "Every admitted request reaches a terminal state", expected: "0 QUEUED / PENDING when quiescent" },
  converge: { id: "converge", name: "Inventory converges", expected: "Redis seats + confirmed = capacity; seats_taken = confirmed" },
  nonneg: { id: "remaining-nonneg", name: "Remaining inventory is never negative", expected: "remaining >= 0" }
};
const SCENARIOS = [
  { id: "S01", key: "baseline", title: "Baseline Registration", summary: "Twenty users register once each at a modest pace; every admission must end in a terminal state.", concepts: ["Redis Lua admission", "Redis Streams fulfilment", "PostgreSQL authority"], params: [P("users", "Users", 20, 1, 200, "users"), P("capacity", "Seats", 100, 1, 500, "seats")], invariants: [INV.terminal, INV.noDup, INV.noOversell, INV.converge] },
  { id: "S02", key: "overselling", title: "Overselling Prevention", summary: "A synchronized burst of users competes for few seats.", concepts: ["Atomic Lua check-and-decrement", "Guarded UPDATE", "CHECK constraint"], params: [P("users", "Users", 200, 1, 1000, "users", { presets: [40, 100, 200, 500, 1000] }), P("capacity", "Seats", 10, 1, 100, "seats", { presets: [10, 50, 100] })], presets: [{ label: "40 / 10", params: { users: 40, capacity: 10 } }, { label: "500 / 50", params: { users: 500, capacity: 50 } }, { label: "1000 / 100", params: { users: 1000, capacity: 100 } }], warnLargeAt: 500, invariants: [INV.noOversell, INV.noDup, INV.nonneg, INV.converge] },
  { id: "S03", key: "duplicate", title: "Duplicate Registration", summary: "One user sends 100 concurrent joins for the same event.", concepts: ["Idempotent admission", "Partial unique index"], params: [P("joins", "Concurrent joins", 100, 2, 500, "requests"), P("capacity", "Seats", 10, 1, 100, "seats")], invariants: [INV.noDup, INV.noOversell, INV.converge] },
  { id: "S04", key: "load", title: "High Concurrency", summary: "Sustained load with k6 (fixture: no load is generated).", concepts: ["k6 virtual users", "Arrival rate", "Latency percentiles"], params: [P("vus", "Virtual users", 200, 10, 1000, "VUs", { presets: [100, 200, 500, 1000] }), P("durationSec", "Duration", 30, 5, 300, "s"), P("capacity", "Seats per event", 500, 10, 5000, "seats")], warnLargeAt: 500, invariants: [INV.noOversell, INV.noDup, INV.terminal, INV.converge] },
  { id: "S05", key: "recovery", title: "Consumer Recovery", summary: "Pause or crash the consumer, then recover.", concepts: ["Consumer group", "Pending entries list", "XCLAIM"], params: [P("users", "Users", 20, 1, 200, "users"), { name: "case", label: "Fault case", type: "select", default: "A_CONSUMER_PAUSED_BEFORE_READ", options: [{ value: "A_CONSUMER_PAUSED_BEFORE_READ", label: "A: paused before read" }, { value: "B_CONSUMER_STOPPED_AFTER_READ_BEFORE_ACK", label: "B: stopped after read, before ack" }] }], invariants: [INV.terminal, INV.noDup, INV.noOversell] },
  { id: "S06", key: "compensation", title: "Inventory Compensation", summary: "Permanent failure releases the seat exactly once.", concepts: ["FAILED transition", "release-and-ack Lua"], params: [P("users", "Users", 10, 1, 100, "users")], invariants: [INV.converge, INV.terminal, INV.nonneg] },
  { id: "S07", key: "eligibility", title: "Event Eligibility", summary: "Not-open, closed, cancelled and full events refuse registrations.", concepts: ["Event meta hash", "409 business codes"], params: [P("users", "Users per event", 20, 1, 200, "users")], invariants: [INV.noOversell, INV.noDup] },
  { id: "S08", key: "cancel", title: "Cancellation & Rebooking", summary: "Cancel releases one seat; the seat is reusable.", concepts: ["Cancel transaction", "release-group-event.lua"], params: [P("capacity", "Seats", 10, 2, 100, "seats")], invariants: [INV.noOversell, INV.converge] }
].map((s) => ({ ...s, sourceFiles: [], tests: [], limitations: [WM + ": scenario metadata is a fixture."] }));

const runs = new Map(); // runId -> { id, scenario, params, events[], clients:Set, status, result, timers[], stopped }
const history = []; // in-memory only
let current = null, counter = 0;
const now = () => new Date().toISOString();

function send(res, code, body, headers = {}) {
  const buf = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": typeof body === "string" ? "text/plain; charset=utf-8" : "application/json", "Cache-Control": "no-store", "X-Perf-Lab-Fixture": "true", ...headers });
  res.end(buf);
}

function paramsOf(sc, input) {
  const out = {};
  for (const p of sc.params) {
    let v = input && input[p.name] !== undefined ? input[p.name] : p.default;
    if (p.type === "select") { if (!p.options.some((o) => o.value === v)) return { error: `${p.name}: not an allowed value` }; out[p.name] = v; continue; }
    if (typeof v !== "number" || !Number.isFinite(v) || v < p.min || v > p.max) return { error: `${p.name} must be between ${p.min} and ${p.max}` };
    out[p.name] = v;
  }
  return { out };
}

function emit(run, name, data) {
  const seq = run.events.length;
  const ev = { seq, name, data };
  run.events.push(ev);
  for (const c of run.clients) write(c, ev);
}
function write(res, ev) { res.write(`id: ${ev.seq}\nevent: ${ev.name}\ndata: ${JSON.stringify(ev.data)}\n\n`); }

function buildResult(run, status) {
  const sc = run.scenario, cfg = run.params;
  const users = cfg.users ?? cfg.joins ?? cfg.vus ?? 20, cap = cfg.capacity ?? 10;
  const confirmed = Math.min(users, cap), rejected = Math.max(0, users - cap);
  const sam = run.samples;
  const last = sam[sam.length - 1] || {};
  const inv = sc.invariants.map((i) => ({ id: i.id, name: i.name, expected: i.expected, observed: `(fixture) invented value for ${i.id}`, result: status === "STOPPED" ? "INCONCLUSIVE" : "PASS", source: i.id === "converge" ? "Redis inspection" : "PostgreSQL verification query", at: now() }));
  const r = {
    schemaVersion: 1, fixture: true, runId: run.id, scenario: { id: sc.id, key: sc.key, title: sc.title }, startedAt: run.startedAt, endedAt: now(), durationMs: Date.now() - run.t0, status,
    git: { commit: "fixture0", branch: "DEV-FIXTURE", dirty: false }, app: { version: WM },
    environment: { os: "DEV FIXTURE", arch: "none", cpu: "none", cpus: 0, memoryGiB: 0, node: process.version, docker: { cpus: 0, memoryGiB: 0 }, composeProject: "none", note: WM },
    config: { ...cfg, effectiveMaxUsers: 1000, note: WM },
    events: [{ label: "fixture event", id: "00000000-0000-4000-8000-000000000000", capacity: cap, initial: { seatsRedis: cap, seatsTaken: 0, confirmed: 0, status: "OPEN" }, final: { seatsRedis: cap - confirmed, seatsTaken: confirmed, confirmed, status: "OPEN" } }],
    http: { total: users, byStatus: { 202: confirmed, 409: rejected }, businessRejections: { FULL: rejected }, infrastructureErrors: 0, throughputRps: { avg: 123.4, peak: 321 }, observedConcurrency: sc.id === "S02" ? { peakInFlight: 77, burstSpreadMs: 41 } : null },
    latency: { admissionMs: { p50: 12.3, p95: 48.8, p99: 90.1, max: 180 }, fulfillmentMs: sc.id === "S01" ? null : { p50: 250, p95: 900, p99: 1500, max: 2100 } },
    registrations: { states: { CONFIRMED: confirmed, NOT_REGISTERED: rejected, ...(sc.id === "S06" ? { FAILED: 6 } : {}) }, failedReasons: sc.id === "S06" ? { CANCELLED: 6 } : {} },
    snapshots: { pre: { redis: { seats: cap, admitted: 0, streamLen: 0 }, pg: { confirmed: 0, seats_taken: 0 } }, post: { redis: { seats: cap - confirmed, admitted: confirmed, streamLen: confirmed }, pg: { confirmed, seats_taken: confirmed } } },
    invariants: inv,
    kpis: { totalRequests: users, distinctParticipants: sc.id === "S03" ? 1 : users, capacity: cap, acceptedAdmissions: confirmed, confirmed, rejected, duplicateRequests: sc.id === "S03" ? users - 1 : 0, duplicateActiveRecords: 0, oversold: 0, remainingInventory: cap - confirmed, pending: 0, compensations: sc.id === "S06" ? 6 : null, throughputRps: 123.4, p95AdmissionMs: 48.8, p99AdmissionMs: 90.1, p95FulfillmentMs: sc.id === "S01" ? null : 900 },
    recovery: sc.id === "S05" ? { type: cfg.case, acceptedBefore: 20, unreadLag: 20, pendingEntries: 0, reclaimed: 0, recoveryMs: 6200, timeline: [{ t: 2000, event: "fixture: fault PAUSED_BEFORE_READ set" }, { t: 5000, event: "fixture: 20 admissions accepted" }, { t: 8000, event: "fixture: fault restored (NONE)" }, { t: 14200, event: "fixture: all terminal" }] } : null,
    samples: sam, grafana: { from: run.t0 - 5000, to: Date.now() + 15000 }, limitations: [WM + ": this whole result is invented sample data."], log: run.log.slice(-100)
  };
  void last;
  return r;
}

function startRun(sc, params) {
  const id = `fixture-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${++counter}`;
  const run = { id, scenario: sc, params, events: [], clients: new Set(), samples: [], log: [], t0: Date.now(), startedAt: now(), status: null, result: null, timers: [], stopRequested: false };
  runs.set(id, run); current = run;
  const log = (m) => { const l = { level: "info", message: `${WM}: ${m}` }; run.log.push(l); emit(run, "log", l); };
  const state = (s) => { run.state = s; emit(run, "state", { state: s, at: now() }); };
  const at = (ms, fn) => run.timers.push(setTimeout(fn, ms));
  const users = params.users ?? params.joins ?? params.vus ?? 20, cap = params.capacity ?? 10, N = 12;
  state("PREPARING TEST DATA"); log("preparing invented test data");
  for (let i = 1; i <= 4; i++) at(i * 400, () => emit(run, "progress", { phase: "prepare", done: i * 5, total: 20, message: `${WM}: prepared ${i * 5} of 20 fixture users` }));
  at(2000, () => { state("WARMING UP"); emit(run, "progress", { phase: "warmup", done: 0, total: 1, message: "warming up (fixture)" }); });
  at(3000, () => {
    state("RUNNING");
    let i = 0, httpTotal = 0;
    const tick = () => {
      if (run.stopRequested || i >= N) return finish();
      i++;
      const f = i / N, conf = Math.round(Math.min(users, cap) * f), add = Math.round(users / N);
      httpTotal += add;
      const s = { seq: i, t: i * 1000, http: { total: httpTotal, byStatus: { 202: Math.min(httpTotal, conf), 409: Math.max(0, httpTotal - conf) }, errors: 0 },
        redis: { seats: cap - conf, admitted: conf, streamLen: conf, streamPending: Math.round(5 * Math.sin(f * 3) + 5), streamLag: Math.max(0, Math.round(12 * (1 - f))), dlqLen: 0 },
        pg: { confirmed: Math.max(0, conf - 1), failed: 0, queued: null, active: Math.max(0, conf - 1) },
        latencyWindow: { admissionP50Ms: 10 + i, admissionP95Ms: 40 + i * 2, admissionP99Ms: 80 + i * 3 } };
      run.samples.push(s); emit(run, "sample", s);
      emit(run, "kpi", { totalRequests: httpTotal, confirmed: Math.max(0, conf - 1), capacity: cap, remainingInventory: cap - conf });
      emit(run, "progress", { phase: "run", done: i, total: N, message: `${WM}: sample ${i} of ${N}` });
      run.timers.push(setTimeout(tick, 1000));
    };
    const finish = () => {
      state("VERIFYING"); emit(run, "progress", { phase: "verify", done: 0, total: 3, message: "verifying (fixture)" });
      at(1000, () => emit(run, "progress", { phase: "verify", done: 1, total: 3, message: "reading PostgreSQL (fixture: nothing read)" }));
      at(2000, () => emit(run, "progress", { phase: "verify", done: 2, total: 3, message: "reading Redis (fixture: nothing read)" }));
      at(3000, () => {
        const status = run.stopRequested ? "STOPPED" : "PASS"; run.status = status; run.result = buildResult(run, status);
        history.unshift({ runId: id, scenario: sc.id, startedAt: run.startedAt, status, gitCommit: "fixture0", summary: WM });
        state(status); emit(run, "done", { status, result: run.result }); current = null;
        for (const c of run.clients) c.end(); run.clients.clear();
      });
    };
    tick();
  });
  return run;
}

const recordedSeed = (() => {
  const sc = SCENARIOS[1], fake = { id: "fixture-recorded-S02", scenario: sc, params: { users: 200, capacity: 10 }, samples: [], log: [{ level: "info", message: WM }], t0: Date.now() - 600000, startedAt: new Date(Date.now() - 600000).toISOString() };
  for (let i = 1; i <= 15; i++) fake.samples.push({ seq: i, t: i * 1000, http: { total: i * 14, byStatus: { 202: Math.min(10, i * 2), 409: i * 14 - Math.min(10, i * 2) }, errors: 0 }, redis: { seats: Math.max(0, 10 - i * 2), admitted: Math.min(10, i * 2), streamLen: Math.min(10, i * 2), streamPending: i % 3, streamLag: Math.max(0, 8 - i), dlqLen: 0 }, pg: { confirmed: Math.min(10, i * 2 - 1 < 0 ? 0 : i * 2 - 1), failed: 0, queued: null, active: Math.min(10, i * 2) }, latencyWindow: { admissionP50Ms: 9 + i % 4, admissionP95Ms: 30 + i, admissionP99Ms: 60 + i * 2 } });
  return buildResult(fake, "PASS");
})();

function csvOf(r) {
  const head = ["seq", "tMs", "httpTotal", "seats", "admitted", "pgConfirmed"];
  return [`# ${WM}`, head.join(","), ...(r.samples || []).map((s) => [s.seq, s.t, s.http?.total, s.redis?.seats, s.redis?.admitted, s.pg?.confirmed].join(","))].join("\n");
}

function body(req) { return new Promise((res) => { let b = ""; req.on("data", (c) => { b += c; if (b.length > 1e5) req.destroy(); }); req.on("end", () => { try { res(b ? JSON.parse(b) : {}); } catch { res(null); } }); }); }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`);
  const p = url.pathname;
  try {
    if (p === "/api/health") return send(res, 200, { fixture: true, env: { composeProject: "DEV FIXTURE (none)", os: "fixture", arch: "-", cpus: 0, memoryGiB: 0, gitCommit: "fixture0", appVersion: WM, note: WM }, services: { edge: "UP", keycloak: "UP", activity: "UP", postgres: "UP", redis: "UP", prometheus: "DOWN", grafana: "UNKNOWN" }, state: current ? current.state : "IDLE", grafanaUrl: "http://127.0.0.1:3001" });
    if (p === "/api/scenarios") return send(res, 200, SCENARIOS);
    if (p === "/api/runs/current") return send(res, 200, current ? { runId: current.id, scenario: current.scenario.id, state: current.state, startedAt: current.startedAt } : null);
    if (p === "/api/runs" && req.method === "GET") return send(res, 200, history);
    if (p === "/api/runs" && req.method === "POST") {
      const b = await body(req); if (!b) return send(res, 400, { error: "invalid JSON" });
      const sc = SCENARIOS.find((s) => s.id === b.scenario); if (!sc) return send(res, 400, { error: "unknown scenario" });
      if (current) return send(res, 409, { error: "a run is already active", runId: current.id });
      const pr = paramsOf(sc, b.params); if (pr.error) return send(res, 400, { error: pr.error });
      const run = startRun(sc, pr.out); return send(res, 202, { runId: run.id });
    }
    let m = p.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (m) {
      const run = runs.get(m[1]); if (!run) return send(res, 404, { error: "unknown run" });
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Perf-Lab-Fixture": "true" });
      const from = Number(url.searchParams.get("from") ?? 0) || 0;
      for (const ev of run.events) if (ev.seq >= from) write(res, ev);
      if (run.status) return res.end();
      run.clients.add(res); req.on("close", () => run.clients.delete(res)); return;
    }
    m = p.match(/^\/api\/runs\/([^/]+)\/stop$/);
    if (m && req.method === "POST") {
      const run = runs.get(m[1]); if (!run || run.status) return send(res, 409, { error: "run is not active" });
      run.stopRequested = true; return send(res, 202, { stopping: true });
    }
    m = p.match(/^\/api\/runs\/([^/]+)\/export$/);
    if (m) {
      const run = runs.get(m[1]); if (!run || !run.result) return send(res, 404, { error: "no result" });
      const f = url.searchParams.get("format");
      if (f === "json") return send(res, 200, run.result);
      if (f === "csv") return send(res, 200, csvOf(run.result), { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${run.id}.csv"` });
      if (f === "html") return send(res, 200, renderReportHtml(run.result), { "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${run.id}.html"` });
      return send(res, 400, { error: "format must be json, csv or html" });
    }
    m = p.match(/^\/api\/runs\/([^/]+)$/);
    if (m) { const run = runs.get(m[1]); return run && run.result ? send(res, 200, run.result) : send(res, 404, { error: "unknown run" }); }
    if (p === "/api/compare") { return send(res, 200, { fixture: true, note: WM }); }
    if (p === "/api/recorded") return send(res, 200, [{ runId: recordedSeed.runId, scenario: "S02", startedAt: recordedSeed.startedAt, status: recordedSeed.status, gitCommit: "fixture0" }]);
    m = p.match(/^\/api\/recorded\/([^/]+)$/);
    if (m) return m[1] === recordedSeed.runId ? send(res, 200, recordedSeed) : send(res, 404, { error: "unknown" });
    if (p.startsWith("/api/")) return send(res, 404, { error: "not found" });

    // static UI (read-only; never dev/ or screenshots/ contents)
    let rel = p === "/" ? "/index.html" : decodeURIComponent(p);
    const file = normalize(join(UI, rel));
    if (!file.startsWith(UI + sep) || /\/(dev|screenshots)\//.test(rel) || !existsSync(file) || !statSync(file).isFile()) return send(res, 404, "not found");
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
    res.end(readFileSync(file));
  } catch (e) { send(res, 500, { error: String(e.message || e) }); }
});
server.listen(PORT, HOST, () => console.log(`DEV FIXTURE server (NOT MEASURED, sample data only) on http://${HOST}:${PORT}`));
