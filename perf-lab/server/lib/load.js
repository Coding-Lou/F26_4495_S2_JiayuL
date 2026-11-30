// Load generation on Node built-ins (node:http with a keep-alive agent). No retries: every request is
// one measured attempt. Responses are classified as
//   accepted   202 / 200 (admitted, or an idempotent current-state answer)
//   rejection  409 with a business code (FULL / CLOSED / NOT_OPEN / CANCELLED)  -> NOT an infrastructure failure
//   infra      5xx, timeouts, connection errors
//   unexpected any other 4xx (401/403/404/400...)
import http from "node:http";
import { performance } from "node:perf_hooks";
import { summarize } from "./stats.js";

/** Runs fn(item, index) for every item with at most `limit` in flight. Rejects on the first error. */
export async function runPool(items, limit, fn) {
  let next = 0;
  let failed = null;
  const worker = async () => {
    while (!failed) {
      const i = next++;
      if (i >= items.length) return;
      try { await fn(items[i], i); } catch (err) { failed = failed ?? err; }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, worker));
  if (failed) throw failed;
}

export function makeClient(baseUrl, { maxSockets = 1200 } = {}) {
  const u = new URL(baseUrl);
  const agent = new http.Agent({ keepAlive: true, maxSockets, maxFreeSockets: maxSockets, keepAliveMsecs: 30_000 });
  // Node's http client must resolve "localhost" the way Docker publishes the port.
  const host = u.hostname === "localhost" ? "127.0.0.1" : u.hostname;

  /**
   * Builds a request without sending it. `ready` resolves once a connected socket is assigned (so a
   * barrier can release many requests at once); `send()` writes it and resolves with the response.
   */
  function prepare(method, path, { token, body, timeoutMs = 20_000 } = {}) {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    if (payload) { headers["content-type"] = "application/json"; headers["content-length"] = Buffer.byteLength(payload); }
    const req = http.request({ agent, host, port: u.port || 80, method, path, headers });
    let sentAt = 0;
    const ready = new Promise((resolve) => {
      req.once("socket", (socket) => {
        if (!socket.connecting) return resolve();
        socket.once("connect", () => resolve());
        socket.once("error", () => resolve());
      });
      req.once("error", () => resolve());
    });
    const result = new Promise((resolve) => {
      let settled = false;
      const finish = (r) => { if (settled) return; settled = true; clearTimeout(timer); resolve(r); };
      const timer = setTimeout(() => { req.destroy(new Error("timeout")); }, timeoutMs);
      timer.unref?.();
      req.once("error", (err) => finish({ status: 0, json: null, ms: Math.round((performance.now() - (sentAt || performance.now())) * 10) / 10, code: null, error: err.message === "timeout" ? "timeout" : (err.code ?? "connection-error"), sentAt }));
      req.once("response", (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.once("error", (err) => finish({ status: 0, json: null, ms: 0, code: null, error: err.code ?? "response-error", sentAt }));
        res.once("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          if (text && /json/.test(res.headers["content-type"] ?? "")) { try { json = JSON.parse(text); } catch { /* not json */ } }
          finish({ status: res.statusCode, json, ms: Math.round((performance.now() - sentAt) * 10) / 10, code: json?.code ?? null, error: null, sentAt, retryAfter: res.headers["retry-after"] ?? null, outcome: json?.outcome ?? null });
        });
      });
    });
    return {
      ready,
      /** Writes the request now. Returns { sentAt, result: Promise }. */
      send() { sentAt = performance.now(); req.end(payload ?? undefined); return result; },
      get sentAt() { return sentAt; },
    };
  }

  const call = (method, path, opts) => { const r = prepare(method, path, opts); return r.send(); };

  /** Opens `n` keep-alive connections ahead of a burst (cheap static route on the edge, not counted). */
  async function warm(n, path = "/healthz") {
    const reqs = Array.from({ length: n }, () => prepare("GET", path, { timeoutMs: 15_000 }));
    await Promise.all(reqs.map((r) => r.ready));
    await Promise.all(reqs.map((r) => r.send()));
  }

  return { prepare, call, warm, agent, destroy: () => agent.destroy() };
}

export function classify(res) {
  if (res.error || res.status === 0) return "infra";
  if (res.status === 202 || res.status === 200) return "accepted";
  if (res.status === 409) return "rejection";
  if (res.status >= 500) return "infra";
  return "unexpected";
}

/** Thread-safe-enough (single thread) accumulator of every measured request of a run. */
export class HttpStats {
  constructor() {
    this.total = 0;
    this.byStatus = {};
    this.rejections = {};
    this.infra = 0;
    this.unexpected = 0;
    this.infraKinds = {};
    this.latencies = [];
    this.window = [];
    this.inFlight = 0;
    this.peakInFlight = 0;
    this.firstSentAt = null;
    this.lastSentAt = null;
    this.firstDoneAt = null;
    this.lastDoneAt = null;
    this.perSecond = new Map();
  }

  begin() {
    this.inFlight++;
    if (this.inFlight > this.peakInFlight) this.peakInFlight = this.inFlight;
  }

  /** Record one finished request. `res` as returned by the client; `sentAt` taken from it. */
  end(res) {
    this.inFlight--;
    this.total++;
    const key = res.error ? res.error : String(res.status);
    this.byStatus[key] = (this.byStatus[key] ?? 0) + 1;
    const kind = classify(res);
    if (kind === "rejection") { const c = res.code ?? "UNKNOWN"; this.rejections[c] = (this.rejections[c] ?? 0) + 1; }
    else if (kind === "infra") { this.infra++; this.infraKinds[key] = (this.infraKinds[key] ?? 0) + 1; }
    else if (kind === "unexpected") this.unexpected++;
    // Latency of every answered request (time to response, including expected 409s).
    if (!res.error) { this.latencies.push(res.ms); this.window.push(res.ms); }
    const now = performance.now();
    if (res.sentAt) { if (this.firstSentAt === null || res.sentAt < this.firstSentAt) this.firstSentAt = res.sentAt; if (res.sentAt > (this.lastSentAt ?? 0)) this.lastSentAt = res.sentAt; }
    if (this.firstDoneAt === null) this.firstDoneAt = now;
    this.lastDoneAt = now;
    const sec = Math.floor(now / 1000);
    this.perSecond.set(sec, (this.perSecond.get(sec) ?? 0) + 1);
    return kind;
  }

  /** Cumulative counters for a time-series sample. */
  counters() {
    return { total: this.total, byStatus: { ...this.byStatus }, errors: this.infra + this.unexpected };
  }

  drainWindow() {
    const w = this.window;
    this.window = [];
    return summarize(w);
  }

  admission() { return summarize(this.latencies); }

  throughput() {
    if (this.total === 0 || this.firstSentAt === null || this.lastDoneAt === null) return null;
    const spanS = Math.max(0.001, (this.lastDoneAt - this.firstSentAt) / 1000);
    let peak = 0;
    for (const n of this.perSecond.values()) if (n > peak) peak = n;
    return { avg: Math.round((this.total / spanS) * 10) / 10, peak };
  }

  summary() {
    return {
      total: this.total,
      byStatus: this.byStatus,
      businessRejections: this.rejections,
      infrastructureErrors: this.infra,
      unexpectedClientErrors: this.unexpected,
      infrastructureErrorKinds: this.infraKinds,
      throughputRps: this.throughput(),
      observedConcurrency: { peakInFlight: this.peakInFlight, burstSpreadMs: this.firstSentAt === null ? null : Math.round((this.lastSentAt - this.firstSentAt) * 10) / 10 },
    };
  }
}

/** Sends one request, counting it in `stats`. Returns the response plus its classification. */
export async function measured(stats, client, method, path, opts) {
  const prepared = client.prepare(method, path, opts);
  stats.begin();
  const res = await prepared.send();
  res.kind = stats.end(res);
  return res;
}

/**
 * Synchronised burst: every request is built and connected first, then all are written in one
 * tight loop. Returns the responses (same order as `specs`) and the measured release spread.
 * specs: [{ method, path, token, body }]
 */
export async function burst(stats, client, specs, { timeoutMs = 30_000, onEach } = {}) {
  const prepared = specs.map((s) => client.prepare(s.method ?? "POST", s.path, { token: s.token, body: s.body, timeoutMs }));
  await Promise.all(prepared.map((p) => p.ready));
  const results = new Array(prepared.length);
  const t0 = performance.now();
  const pending = prepared.map((p, i) => {
    stats.begin();
    return p.send().then((res) => { res.kind = stats.end(res); results[i] = res; onEach?.(res, i); });
  });
  const releaseMs = Math.round((performance.now() - t0) * 10) / 10;
  await Promise.all(pending);
  const sent = results.map((r) => r.sentAt).filter(Boolean);
  const spreadMs = sent.length ? Math.round((Math.max(...sent) - Math.min(...sent)) * 10) / 10 : null;
  return { results, releaseMs, spreadMs, peakInFlight: stats.peakInFlight };
}

/**
 * Fulfilment latency: for each accepted participant, poll the status endpoint until a terminal state
 * and record (first terminal observation - join response time). Resolution = polling interval +
 * status request latency, recorded in the result limitations. Bounded by `deadlineMs`.
 */
export async function trackFulfilment(client, items, { intervalMs = 100, deadlineMs = 60_000, concurrency = 100, signal } = {}) {
  const terminal = (s) => s === "CONFIRMED" || s === "FAILED" || s === "NOT_REGISTERED";
  const out = { latenciesMs: [], states: {}, reasons: {}, unresolved: 0, polls: 0 };
  await runPool(items, concurrency, async (it) => {
    const start = it.joinedAt ?? performance.now();
    const deadline = performance.now() + deadlineMs;
    let state = null;
    while (performance.now() < deadline && !signal?.aborted) {
      const r = await client.call("GET", `/api/group-events/${it.eventId}/registrations/me`, { token: it.token, timeoutMs: 10_000 });
      out.polls++;
      if (r.status === 200 && r.json?.status) {
        state = r.json.status;
        if (terminal(state) && !(state === "NOT_REGISTERED" && !it.acceptNotRegistered)) {
          out.latenciesMs.push(Math.round((performance.now() - start) * 10) / 10);
          out.states[state] = (out.states[state] ?? 0) + 1;
          if (state === "FAILED") out.reasons[r.json.reason ?? "UNKNOWN"] = (out.reasons[r.json.reason ?? "UNKNOWN"] ?? 0) + 1;
          it.finalState = state; it.finalReason = r.json.reason ?? null;
          return;
        }
      }
      await new Promise((res) => setTimeout(res, intervalMs));
    }
    out.unresolved++;
    out.states[state ?? "UNKNOWN"] = (out.states[state ?? "UNKNOWN"] ?? 0) + 1;
    it.finalState = state;
  });
  return out;
}
