// Performance & Reliability Lab orchestrator: HTTP API + Server-Sent Events + static UI.
// Binds 127.0.0.1 by default. No endpoint accepts SQL, shell, URLs or file paths; everything that touches the
// system under test is an allowlisted operation inside a scenario (see SPEC section 2).
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig, publicConfig, secretValues, environmentInfo, gitInfo, appVersion, serviceHealth } from "./lib/env.js";
import { makePg } from "./lib/pg.js";
import { makeRedis } from "./lib/redis.js";
import { makeFaults } from "./lib/faults.js";
import { makeRedactor } from "./lib/sanitize.js";
import { makeArtifacts, RUN_ID_RE } from "./lib/artifacts.js";
import * as metrics from "./lib/metrics.js";
import { createRunner } from "./runner.js";
import { SCENARIOS, describe } from "./scenarios/index.js";
import { makeConnect } from "./lib/events/connect.js";
import { makeProm } from "./lib/events/prom.js";
import { makeNotif } from "./lib/events/notif.js";
import { collectLive } from "./lib/events/live.js";

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".map": "application/json" };

export function createServer(overrides = {}) {
  const cfg = loadConfig(overrides);
  const redactor = makeRedactor(secretValues(cfg));
  const pg = makePg(cfg), redis = makeRedis(cfg), faults = makeFaults(cfg);
  const artifacts = makeArtifacts(cfg, redactor);
  // Curated, genuinely recorded runs shipped with the repository (read-only; promoted by hand from results/).
  const recorded = makeArtifacts({ ...cfg, resultsDir: join(cfg.resultsDir, "..", "recorded") }, redactor);
  const runner = createRunner({ cfg, deps: { pg, redis, faults, metrics }, artifacts, redactor });

  // Event-driven components (read-only observation for GET /api/events/live).
  const edConnect = makeConnect(cfg), edProm = makeProm(cfg, { timeoutMs: 1500 }), edNotif = makeNotif(cfg);
  let liveCache = null;
  async function live() {
    if (liveCache && Date.now() - liveCache.at < 2000) return liveCache.value;
    const value = await collectLive({ cfg, connect: edConnect, prom: edProm, notif: edNotif });
    liveCache = { at: Date.now(), value };
    return value;
  }

  let healthCache = null;
  async function health() {
    if (healthCache && Date.now() - healthCache.at < 4000) return healthCache.value;
    const [services, env, git, fault] = await Promise.all([serviceHealth(cfg, { pg, redis }), environmentInfo(cfg), gitInfo(cfg), faults.status()]);
    const value = { env: { ...env, gitCommit: git.commit, gitBranch: git.branch, gitDirty: git.dirty, appVersion: appVersion(cfg) }, services, faultSwitch: { available: fault.available, reason: fault.available ? null : fault.reason }, config: publicConfig(cfg), grafanaUrl: cfg.grafanaUrl };
    healthCache = { at: Date.now(), value };
    return value;
  }

  const json = (res, status, body, extra = {}) => {
    const data = JSON.stringify(body);
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra });
    res.end(data);
  };

  const allowedHost = (host) => {
    if (!host) return false;
    const h = host.toLowerCase();
    return [`127.0.0.1:${cfg.port}`, `localhost:${cfg.port}`, `[::1]:${cfg.port}`].includes(h) || (cfg.port === 80 && ["127.0.0.1", "localhost"].includes(h));
  };

  async function readBody(req, limit = 16 * 1024) {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 }); chunks.push(c); }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text) return {};
    try { return JSON.parse(text); } catch { throw Object.assign(new Error("body is not valid JSON"), { status: 400 }); }
  }

  function sse(req, res, runId, from) {
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no", "x-content-type-options": "nosniff" });
    res.write("retry: 2000\n\n");
    const send = (item) => { res.write(`id: ${item.seq}\nevent: ${item.event}\ndata: ${JSON.stringify(item.data)}\n\n`); if (item.event === "done") { cleanup(); res.end(); } };
    const sub = runner.subscribe(runId, from, send);
    if (!sub) {
      // A finished run from an earlier server process: replay its stored outcome only.
      const stored = artifacts.read(runId);
      if (!stored) { res.end(); return; }
      send({ seq: 1, event: "state", data: { state: stored.status, at: stored.endedAt, seq: 1 } });
      send({ seq: 2, event: "done", data: { status: stored.status, result: stored, seq: 2 } });
      return;
    }
    const hb = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
    const cleanup = () => { clearInterval(hb); sub.unsubscribe(); };
    req.on("close", cleanup);
    if (sub.finished && !sub.run.events.some((e) => e.event === "done" && e.seq > from)) { cleanup(); res.end(); }
  }

  function compare(aId, bId) {
    const a = artifacts.read(aId), b = artifacts.read(bId);
    if (!a || !b) return { status: 404, body: { error: "run not found" } };
    if (a.scenario.id !== b.scenario.id) return { status: 400, body: { error: "runs belong to different scenarios" } };
    const kpiKeys = [...new Set([...Object.keys(a.kpis ?? {}), ...Object.keys(b.kpis ?? {})])];
    const kpis = kpiKeys.map((k) => {
      const x = a.kpis?.[k] ?? null, y = b.kpis?.[k] ?? null;
      const d = typeof x === "number" && typeof y === "number" ? Math.round((y - x) * 100) / 100 : null;
      return { key: k, a: x, b: y, delta: d, pct: d !== null && x ? Math.round((d / x) * 1000) / 10 : null };
    });
    const ids = [...new Set([...(a.invariants ?? []).map((i) => i.id), ...(b.invariants ?? []).map((i) => i.id)])];
    const invariants = ids.map((id) => {
      const x = (a.invariants ?? []).find((i) => i.id === id), y = (b.invariants ?? []).find((i) => i.id === id);
      return { id, name: (x ?? y).name, a: x?.result ?? null, b: y?.result ?? null, changed: (x?.result ?? null) !== (y?.result ?? null) };
    });
    const slim = (r) => ({ runId: r.runId, startedAt: r.startedAt, status: r.status, config: r.config, gitCommit: r.git?.commit ?? null, environment: { cpu: r.environment?.cpu, cpus: r.environment?.cpus, docker: r.environment?.docker } });
    return { status: 200, body: { scenario: a.scenario, a: slim(a), b: slim(b), kpis, invariants, latency: { a: a.latency, b: b.latency } } };
  }

  function serveStatic(req, res, pathname) {
    let rel = decodeURIComponent(pathname);
    if (rel === "/") rel = "/index.html";
    const root = normalize(cfg.uiDir) + sep;
    const full = normalize(join(cfg.uiDir, rel));
    if (!full.startsWith(root) && full !== normalize(cfg.uiDir)) return json(res, 403, { error: "forbidden" });
    if (!existsSync(full) || !statSync(full).isFile()) {
      if (rel === "/index.html") {
        res.writeHead(200, { "content-type": MIME[".html"] });
        return res.end("<!doctype html><meta charset=utf-8><title>Performance Lab</title><body style=\"font:16px system-ui;background:#0f1419;color:#e6edf3;padding:2rem\"><h1>Performance &amp; Reliability Lab</h1><p>The UI files are not installed yet (perf-lab/ui). The API is available under /api.</p>");
      }
      return json(res, 404, { error: "not found" });
    }
    res.writeHead(200, { "content-type": MIME[extname(full).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-cache", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer" });
    res.end(readFileSync(full));
  }

  async function route(req, res) {
    const url = new URL(req.url, "http://localhost");
    const path = url.pathname;
    const method = req.method;
    if (!allowedHost(req.headers.host)) return json(res, 403, { error: "host not allowed" });
    if (method === "POST") {
      const origin = req.headers.origin;
      if (origin && !allowedHost(new URL(origin).host)) return json(res, 403, { error: "origin not allowed" });
    }

    if (path === "/api/health" && method === "GET") {
      const h = await health();
      return json(res, 200, { ...h, state: runner.stateNow() });
    }
    if (path === "/api/events/live" && method === "GET") return json(res, 200, await live());
    if (path === "/api/scenarios" && method === "GET") return json(res, 200, Object.values(SCENARIOS).map(describe));
    if (path === "/api/runs" && method === "POST") {
      const body = await readBody(req);
      if (typeof body.scenario !== "string") return json(res, 400, { error: "scenario is required" });
      const r = runner.start(body.scenario, body.params);
      return json(res, r.status, r.body);
    }
    if (path === "/api/runs" && method === "GET") return json(res, 200, artifacts.list());
    if (path === "/api/recorded" && method === "GET") return json(res, 200, recorded.list());
    const rec = path.match(/^\/api\/recorded\/([^/]+)$/);
    if (rec && method === "GET") {
      if (!RUN_ID_RE.test(rec[1])) return json(res, 400, { error: "invalid run id" });
      const stored = recorded.read(rec[1]);
      return stored ? json(res, 200, stored) : json(res, 404, { error: "recorded run not found" });
    }
    if (path === "/api/runs/current" && method === "GET") return json(res, 200, runner.currentSummary());
    if (path === "/api/compare" && method === "GET") {
      const a = url.searchParams.get("a") ?? "", b = url.searchParams.get("b") ?? "";
      if (!RUN_ID_RE.test(a) || !RUN_ID_RE.test(b)) return json(res, 400, { error: "invalid run id" });
      const r = compare(a, b);
      return json(res, r.status, r.body);
    }
    const m = path.match(/^\/api\/runs\/([^/]+)(?:\/(events|stop|export))?$/);
    if (m) {
      const id = m[1], sub = m[2];
      if (!RUN_ID_RE.test(id)) return json(res, 400, { error: "invalid run id" });
      if (sub === "events" && method === "GET") return sse(req, res, id, Number(url.searchParams.get("from") ?? req.headers["last-event-id"] ?? 0) || 0);
      if (sub === "stop" && method === "POST") { const r = runner.stop(id); return json(res, r.status, r.body); }
      if (sub === "export" && method === "GET") {
        const format = url.searchParams.get("format") ?? "json";
        const part = url.searchParams.get("part");
        const map = { json: ["result.json", "application/json; charset=utf-8"], csv: [part === "samples" ? "samples.csv" : "summary.csv", "text/csv; charset=utf-8"], html: ["report.html", "text/html; charset=utf-8"] };
        if (!map[format]) return json(res, 400, { error: "format must be json, csv or html" });
        const data = artifacts.file(id, map[format][0]);
        if (!data) return json(res, 404, { error: "run not found" });
        res.writeHead(200, { "content-type": map[format][1], "content-disposition": `attachment; filename="${id}-${map[format][0]}"`, "x-content-type-options": "nosniff", "cache-control": "no-store" });
        return res.end(data);
      }
      if (!sub && method === "GET") {
        const live = runner.recentRun(id);
        if (live && !live.result) return json(res, 200, { runId: id, scenario: live.scenarioId, state: live.state, inProgress: true, startedAt: live.startedAt, params: live.params, progress: live.progress });
        const stored = artifacts.read(id);
        return stored ? json(res, 200, stored) : json(res, 404, { error: "run not found" });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    if (path.startsWith("/api/")) return json(res, 404, { error: "not found" });
    if (method !== "GET" && method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    return serveStatic(req, res, path);
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      if (res.headersSent) { res.end(); return; }
      json(res, err.status ?? 500, { error: err.status ? err.message : "internal error" });
    });
  });
  return { server, cfg, runner, artifacts, health };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { server, cfg, runner } = createServer();
  server.listen(cfg.port, cfg.host, () => {
    console.log(`Performance & Reliability Lab orchestrator: http://${cfg.host}:${cfg.port}  (compose project ${cfg.composeProject})`);
  });
  // Stop an active run first: traffic stops, the consumer fault mode is restored, the verification runs.
  const shutdown = async () => {
    const cur = runner.currentSummary();
    if (cur) { runner.stop(cur.runId); await Promise.race([runner.recentRun(cur.runId)?.done, new Promise((r) => setTimeout(r, 40_000))]); }
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
