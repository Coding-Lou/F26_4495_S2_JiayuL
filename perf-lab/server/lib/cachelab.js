// Client of the cache lab endpoints of activity-service (/internal/perf-lab/cache/**) plus the pure helpers that
// turn their counters into per-run measurements. Everything here is allowlisted: a fixed list of operations,
// the lab key is only ever sent as a header (never logged or stored), event ids are validated as UUIDs.
//
// Counters of an instance are cumulative since its process started. They are NEVER reported as they are:
// every figure of a run is the difference between a snapshot taken before and one taken after.
import { performance } from "node:perf_hooks";
import { makeClient, HttpStats } from "./load.js";
import { assertUuid, sleep } from "./env.js";
import { summarize } from "./stats.js";
import { Blocked } from "../scenarios/common.js";

const GAUGES = new Set(["otc.cache.rebuild.inflight", "otc.cache.invalidation.outbox.pending"]);

// ------------------------------------------------------------------------------------------ pure helpers

/** "otc.cache.reads{application=x,resource=event_detail,source=l1}" -> { name, tags, field }. */
export function parseMeterKey(key) {
  const m = String(key).match(/^([^{]+?)(?:\{(.*)\})?(\.count|\.totalMs)?$/);
  if (!m) return { name: key, tags: {}, field: null };
  const tags = {};
  if (m[2]) for (const part of m[2].split(",")) { const i = part.indexOf("="); if (i > 0) tags[part.slice(0, i)] = part.slice(i + 1); }
  return { name: m[1], tags, field: m[3] ?? null };
}

export function parseMeters(raw) {
  return Object.entries(raw ?? {}).map(([k, v]) => ({ ...parseMeterKey(k), value: Number(v) }));
}

const matches = (m, name, tags) => m.name === name && Object.entries(tags).every(([k, v]) => m.tags[k] === v);
/** Sum of the counter samples named `name` whose tags include `tags` (timers: pass field ".count"). */
export function sumMeters(list, name, tags = {}, field = null) {
  let total = 0;
  for (const m of list) if (matches(m, name, tags) && (m.field ?? null) === field) total += m.value;
  return total;
}

/** after - before for counters and timer counts; gauges are dropped (a difference of a gauge means nothing). */
export function diffMeters(before, after) {
  const key = (m) => `${m.name}|${JSON.stringify(Object.entries(m.tags).sort())}|${m.field ?? ""}`;
  const prev = new Map(before.map((m) => [key(m), m.value]));
  const out = [];
  for (const m of after) {
    if (GAUGES.has(m.name)) continue;
    out.push({ ...m, value: m.value - (prev.get(key(m)) ?? 0) });
  }
  return out;
}

/** Standard reading of a (delta) meter list. */
export function aggregate(meters) {
  const s = (n, t, f) => sumMeters(meters, n, t, f ?? null);
  const reads = (src) => s("otc.cache.reads", { resource: "event_detail", source: src });
  const req = (layer, outcome) => s("otc.cache.requests", { resource: "event_detail", layer, outcome });
  const r = {
    reads: { l0: reads("l0"), l1: reads("l1"), l2: reads("l2"), origin: reads("origin"), coalesced: reads("coalesced") },
    layers: {
      l0: { hit: req("l0", "hit"), miss: req("l0", "miss") },
      l1: { hit: req("l1", "hit"), miss: req("l1", "miss") },
      l2: { hit: req("l2", "hit"), miss: req("l2", "miss"), error: req("l2", "error") },
    },
    origin: { detail: s("otc.cache.origin.loads", { resource: "event_detail" }), seats: s("otc.cache.origin.loads", { resource: "event_seats" }), revision: s("otc.cache.origin.loads", { resource: "event_revision" }) },
    singleFlight: {
      localLeaders: s("otc.cache.rebuild.leaders", { scope: "local" }), localFollowers: s("otc.cache.rebuild.followers", { scope: "local" }),
      distributedLeaders: s("otc.cache.rebuild.leaders", { scope: "distributed" }), distributedFollowers: s("otc.cache.rebuild.followers", { scope: "distributed" }),
      failures: s("otc.cache.rebuild.failures", {}),
    },
    lock: {
      acquired: s("otc.cache.lock.acquired", {}), contention: s("otc.cache.lock.contention", {}), timeout: s("otc.cache.lock.timeout", {}),
      ownershipRejectedPopulate: s("otc.cache.lock.ownership.rejected", { where: "populate" }), ownershipRejectedRelease: s("otc.cache.lock.ownership.rejected", { where: "release" }),
    },
    fence: {
      accepted: s("otc.cache.fence.accepted", {}), advanced: s("otc.cache.fence.advanced", {}), recovery: s("otc.cache.fence.recovery", {}),
      rejectedStale: s("otc.cache.fence.rejected", { reason: "stale_version" }), rejectedNotOwner: s("otc.cache.fence.rejected", { reason: "not_owner" }),
      rejectedSuperseded: s("otc.cache.fence.rejected", { reason: "superseded" }), rejectedTotal: s("otc.cache.fence.rejected", {}),
    },
    invalidation: {
      published: s("otc.cache.invalidation.published", {}), processedRelay: s("otc.cache.invalidation.processed", { source: "relay" }),
      processedPubsub: s("otc.cache.invalidation.processed", { source: "pubsub" }), processedReconcile: s("otc.cache.invalidation.processed", { source: "reconcile" }),
      failed: s("otc.cache.invalidation.failed", {}), droppedByLab: s("otc.cache.invalidation.failed", { stage: "dropped_by_lab" }),
    },
    fallback: { redisUnavailable: s("otc.cache.fallback.origin", { reason: "redis_unavailable" }), lockTimeout: s("otc.cache.fallback.origin", { reason: "lock_timeout" }), localWaitTimeout: s("otc.cache.fallback.origin", { reason: "local_wait_timeout" }), rejected: s("otc.cache.fallback.rejected", {}) },
    redisErrors: s("otc.cache.redis.errors", {}),
    negativeHits: s("otc.cache.negative.hits", {}),
  };
  r.reads.total = r.reads.l0 + r.reads.l1 + r.reads.l2 + r.reads.origin + r.reads.coalesced;
  r.origin.total = r.origin.detail + r.origin.seats + r.origin.revision;
  return r;
}

/** End-to-end effectiveness: the share of logical reads that did not cause a metadata load. */
export function hitRatio(agg) {
  const t = agg.reads.total;
  return t > 0 ? Math.round(((t - agg.reads.origin) / t) * 10000) / 100 : null;
}

export const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};
export const range = (xs) => { const v = xs.filter((x) => Number.isFinite(x)); return v.length ? { min: Math.min(...v), max: Math.max(...v) } : null; };
/** (before - after) / before in percent, rounded to 0.1; null when the baseline is 0 or unknown. Positive = reduction. */
export const reductionPct = (before, after) => (Number.isFinite(before) && Number.isFinite(after) && before > 0 ? Math.round(((before - after) / before) * 1000) / 10 : null);
/** (after - before) / before in percent; positive = increase. */
export const increasePct = (before, after) => (Number.isFinite(before) && Number.isFinite(after) && before > 0 ? Math.round(((after - before) / before) * 1000) / 10 : null);

/**
 * Database-side evidence: primary-key index scans against the application's origin loads.
 * group_events_pkey also carries a steady background (the postgres exporter's queries), so the expected delta is
 * `loads + background rate x window`. Fewer than MIN_RESOLVABLE loads cannot be told apart from that background:
 * then the check is NOT RUN (reported as such), never PASS.
 */
export const MIN_RESOLVABLE = 20;
export function dbEvidence(dbDelta, appOriginTotal, { windowSec = 0, bgRate = null } = {}) {
  if (dbDelta === null || dbDelta === undefined || bgRate === null) return { result: "INCONCLUSIVE", note: "pg_stat_user_tables or the background rate was not readable" };
  const noise = bgRate * windowSec;
  const excess = dbDelta - noise;
  const base = `database counted ${dbDelta} group_events table scans in ${windowSec.toFixed(0)} s (background about ${noise.toFixed(0)}), the application ${appOriginTotal} origin loads`;
  if (appOriginTotal < MIN_RESOLVABLE) return { result: "NOT RUN", note: `${base}: fewer than ${MIN_RESOLVABLE} loads cannot be separated from the background, not evaluated` };
  const tol = Math.max(12, Math.round(appOriginTotal * 0.05)) + 6; // one exporter scrape step is 6
  if (Math.abs(excess - appOriginTotal) <= tol) return { result: "PASS", note: `${base}; difference ${Math.round(excess - appOriginTotal)} within +-${tol}` };
  return { result: "INCONCLUSIVE", note: `${base}; difference ${Math.round(excess - appOriginTotal)} exceeds +-${tol}` };
}

// ------------------------------------------------------------------------------------------ the lab client

const REPLICA_PORT_STEP = 1;
const QUIET_MS = 11_500;
let bgMemo = null;

export function replicaUrls(cfg) {
  const u = new URL(cfg.activityBase);
  const base = Number(u.port || 80);
  return [0, 1].map((i) => ({ name: `replica-${i + 1}`, url: `${u.protocol}//${u.hostname}:${base + i * REPLICA_PORT_STEP}` }));
}

export function makeCacheLab(ctx) {
  const { cfg, deps } = ctx;
  const key = cfg.faultKey;
  const replicas = replicaUrls(cfg).map((r) => ({ ...r, client: makeClient(r.url, { maxSockets: 700 }), up: false, instance: null }));
  let lastTouch = Date.now();
  const touched = { strategy: new Set(), redis: new Set(), drop: new Set(), reconcile: new Set(), gates: new Set() };

  const headers = () => ({ "X-Perf-Lab-Key": key });
  async function lab(r, method, path, body) {
    try {
      const res = await fetch(`${r.url}/internal/perf-lab/cache${path}`, {
        method, headers: { ...headers(), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(6000),
      });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
      return { status: res.status, json };
    } catch (err) {
      return { status: 0, json: null, error: err.name === "TimeoutError" ? "timeout" : "connection-error" };
    }
  }

  const cl = {
    replicas,
    active: () => replicas.filter((r) => r.up),
    lab,

    /** Probes the replicas. `need` = how many must be reachable, else the run is BLOCKED with the reason. */
    async init(need = 1) {
      if (!key) throw new Blocked("the cache lab switch is not configured: PERF_LAB_KEY is missing (deploy/perf-lab/.env.perf; run scripts/perf-lab-up.sh).");
      for (const r of replicas) {
        const s = await lab(r, "GET", "/strategy");
        r.up = s.status === 200;
        if (s.status === 403) throw new Blocked("the activity-service refused the lab key (HTTP 403): its key differs from deploy/perf-lab/.env.perf. Re-run scripts/perf-lab-up.sh.");
        if (s.status === 404 && r === replicas[0]) throw new Blocked("the activity-service has no cache lab endpoint (HTTP 404): it runs an older image or the lab overlay is not active. Run scripts/perf-lab-up.sh --build.");
      }
      if (!replicas[0].up) throw new Blocked("replica-1 (127.0.0.1:8084) does not answer the cache lab endpoint. Start the stack with scripts/perf-lab-up.sh.");
      const up = replicas.filter((r) => r.up).length;
      if (up < need) throw new Blocked(`this experiment needs ${need} activity-service replicas but ${up} answer. Start the second replica: scripts/perf-lab-up.sh --instances 2 (it listens on 127.0.0.1:8085).`);
      for (const r of replicas.filter((x) => x.up)) {
        const st = await lab(r, "GET", "/state/00000000-0000-4000-8000-000000000000");
        r.instance = st.json?.instance ?? null;
      }
      if (need >= 2 && new Set(replicas.filter((r) => r.up).map((r) => r.instance)).size < 2) throw new Blocked("the two lab ports answer from the same instance, not from two replicas.");
      return cl;
    },

    state: async (r, id) => (await lab(r, "GET", `/state/${assertUuid(id)}`)).json,
    async counters(r) { const c = await lab(r, "GET", "/counters"); return c.status === 200 ? { meters: parseMeters(c.json.meters), l1Size: c.json.l1Size ?? null, instance: c.json.instance } : null; },
    async evictAll(id) { await Promise.all(cl.active().map((r) => lab(r, "POST", `/evict/${assertUuid(id)}`))); },
    async strategy(r, s) { touched.strategy.add(r); return (await lab(r, "POST", "/strategy", { strategy: s })).json?.strategy === s; },
    async strategyAll(s) { const rs = await Promise.all(cl.active().map((r) => cl.strategy(r, s))); return rs.every(Boolean); },
    async redisFault(r, seconds) { touched.redis.add(r); return seconds ? lab(r, "POST", "/redis-fault", { seconds }) : lab(r, "DELETE", "/redis-fault"); },
    async dropInvalidations(r, seconds) { touched.drop.add(r); return seconds ? lab(r, "POST", "/invalidation-drop", { seconds }) : lab(r, "DELETE", "/invalidation-drop"); },
    async reconcile(r, enabled) { touched.reconcile.add(r); return lab(r, "POST", "/reconcile", { enabled }); },
    async arm(r, id) { touched.gates.add({ r, id }); return lab(r, "POST", `/gate/${assertUuid(id)}/arm`); },
    async release(r, id) { return lab(r, "POST", `/gate/${assertUuid(id)}/release`); },

    /** Puts every runtime switch back to its neutral position. Idempotent; safe to call from finally. */
    async restoreAll() {
      const issues = [];
      for (const r of replicas.filter((x) => x.up)) {
        try {
          await lab(r, "POST", "/strategy", { strategy: "FULL" });
          await lab(r, "DELETE", "/redis-fault");
          await lab(r, "DELETE", "/invalidation-drop");
          await lab(r, "POST", "/reconcile", { enabled: true });
          const st = (await lab(r, "GET", "/state/00000000-0000-4000-8000-000000000000")).json;
          if (!st || st.strategy !== "FULL" || st.redisFaultActive || st.dropInvalidations || !st.reconcileEnabled) issues.push(`${r.name} did not confirm the neutral state`);
        } catch { issues.push(`${r.name}: restore failed`); }
      }
      for (const g of touched.gates) { try { await lab(g.r, "POST", `/gate/${g.id}/release`); } catch { /* best effort */ } }
      return issues;
    },

    /** Marks database activity caused by the lab (event creation, reads, admin calls): statistics settle after it. */
    touch() { lastTouch = Date.now(); },

    /** Public read of one event on one replica (no token). */
    async read(r, id) {
      const t0 = Date.now();
      const res = await r.client.call("GET", `/api/group-events/${assertUuid(id)}`);
      lastTouch = Date.now();
      return { ...res, at: t0 };
    },

    /**
     * One synchronised burst across replicas: every request is built and connected first, then all are
     * written in one tight loop. specs = [{ replica, id }]. Returns { results, stats, spreadMs, wallMs }.
     */
    async burst(specs) {
      await warmConnections(specs);
      const stats = new HttpStats();
      const prepared = specs.map((s) => ({ s, p: s.replica.client.prepare("GET", `/api/group-events/${assertUuid(s.id)}`, { timeoutMs: 30_000 }) }));
      await Promise.all(prepared.map((x) => x.p.ready));
      const results = new Array(prepared.length);
      const t0 = performance.now();
      const pending = prepared.map((x, i) => { stats.begin(); return x.p.send().then((res) => { res.kind = stats.end(res); res.replica = x.s.replica.name; results[i] = res; }); });
      await Promise.all(pending);
      const wallMs = Math.round((performance.now() - t0) * 10) / 10;
      lastTouch = Date.now();
      const sent = results.map((r) => r.sentAt).filter(Boolean);
      const spreadMs = sent.length ? Math.round((Math.max(...sent) - Math.min(...sent)) * 10) / 10 : null;
      return { results, stats, spreadMs, wallMs };
    },

    /** `total` sequential-per-worker reads with `concurrency` workers over the given (replica, id) targets. */
    async pool(targets, total, concurrency) {
      const stats = new HttpStats();
      const results = [];
      let next = 0;
      const t0 = performance.now();
      const worker = async () => {
        while (!ctx.stopped) {
          const i = next++; if (i >= total) return;
          const t = targets[i % targets.length];
          stats.begin();
          const res = await t.replica.client.call("GET", `/api/group-events/${assertUuid(t.id)}`);
          res.kind = stats.end(res); res.replica = t.replica.name; results.push(res);
        }
      };
      await Promise.all(Array.from({ length: concurrency }, worker));
      lastTouch = Date.now();
      return { results, stats, wallMs: Math.round((performance.now() - t0) * 10) / 10 };
    },

    /** Counter snapshot of every active replica, plus the database's index-scan counter (settled). */
    async snapshot({ pk = true } = {}) {
      const per = {};
      await Promise.all(cl.active().map(async (r) => { per[r.name] = await cl.counters(r); }));
      let dbScans = null;
      if (pk) dbScans = await cl.settledPkScans();
      return { at: new Date().toISOString(), per, pk: dbScans?.value ?? null, pkAt: dbScans?.at ?? null };
    },
    /**
     * pg_stat_user_indexes.idx_scan of group_events_pkey once the statistics are complete: PostgreSQL flushes the
     * pending statistics of IDLE backends only every ~10 s, so the reading waits until the lab itself has been quiet
     * for QUIET_MS, then reads twice (the later value wins if a background scrape landed in between).
     */
    async settledPkScans() {
      const wait = QUIET_MS - (Date.now() - lastTouch);
      if (wait > 0) await sleep(wait, ctx.signal);
      try {
        const a = await deps.pg.tableScans();
        await sleep(1200, ctx.signal);
        const b = await deps.pg.tableScans();
        return { value: b ?? a, at: Date.now() };
      } catch { return null; }
    },
    /** Background scan rate of group_events_pkey (scans per second) with no application load, memoised for 15 min. */
    async calibrateBackground() {
      if (bgMemo && Date.now() - bgMemo.at < 900_000) return bgMemo.rate;
      ctx.log("info", "calibrating the background table-scan rate of PostgreSQL (about 25 s of silence)");
      const a = await cl.settledPkScans();
      await sleep(20_000, ctx.signal);
      const b = await cl.settledPkScans();
      if (!a || !b || b.at <= a.at) return null;
      bgMemo = { at: Date.now(), rate: (b.value - a.value) / ((b.at - a.at) / 1000) };
      ctx.log("info", `background rate: ${bgMemo.rate.toFixed(2)} scans/s`);
      return bgMemo.rate;
    },
    backgroundRate: () => bgMemo?.rate ?? null,
    /** Differences between two snapshots: per replica and summed. */
    delta(a, b) {
      const per = {}, all = [];
      for (const name of Object.keys(b.per)) {
        const x = a.per[name], y = b.per[name];
        if (!x || !y) continue;
        const d = diffMeters(x.meters, y.meters);
        per[name] = aggregate(d); all.push(...d);
      }
      // `all` holds one entry per replica per meter; aggregate() sums matching ones.
      return { per, total: aggregate(all), pk: a.pk !== null && b.pk !== null ? b.pk - a.pk : null, pkWindowSec: a.pkAt && b.pkAt ? (b.pkAt - a.pkAt) / 1000 : null, l1Size: Object.fromEntries(Object.entries(b.per).map(([n, v]) => [n, v?.l1Size ?? null])) };
    },

    /** Waits until the L2 fence of an event reaches `revision` (and every active replica's L1 watermark does). */
    async waitFence(id, revision, { timeoutMs = 6000, watermarks = false } = {}) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs && !ctx.stopped) {
        const sts = await Promise.all(cl.active().map((r) => cl.state(r, id)));
        const fenceOk = sts.some((s) => (s?.l2?.fence ?? -1) >= revision);
        const wmOk = !watermarks || sts.every((s) => (s?.l1?.watermark ?? 0) >= revision);
        if (fenceOk && wmOk) return Date.now() - t0;
        await sleep(40, ctx.signal);
      }
      return null;
    },
    summarize: (results) => summarize(results.filter((x) => !x.error && x.status !== 0).map((x) => x.ms)),
  };
  ctx.onCleanup(async () => { const issues = await cl.restoreAll(); if (issues.length) ctx.gap(`runtime switches not confirmed neutral: ${issues.join("; ")}`); for (const r of replicas) r.client.destroy(); });
  return cl;
}

export const sameBody = (results) => {
  const bodies = results.filter((r) => r.status === 200).map((r) => JSON.stringify(r.json));
  return { n: bodies.length, identical: bodies.every((b) => b === bodies[0]) };
};

/**
 * Opens the keep-alive sockets a burst needs BEFORE the measured part, in waves of 50 new connections.
 * Why: Docker Desktop's published port intermittently answers ECONNRESET when ~300 brand-new TCP
 * connections arrive in one instant (reproduced with a plain Node script, no cache and no Redis fault
 * involved), which would make a cache scenario fail for a reason that has nothing to do with the cache.
 * The warm-up uses /actuator/health, which touches no cache or database counter. It only prepares sockets;
 * the burst itself, its barrier and every verdict are unchanged, and any reset left in the burst is still
 * reported as a failure.
 */
async function warmConnections(specs) {
  const perReplica = new Map();
  for (const s of specs) perReplica.set(s.replica, (perReplica.get(s.replica) ?? 0) + 1);
  await Promise.all([...perReplica].map(async ([replica, need]) => {
    for (let width = 50; ; width += 50) {
      const n = Math.min(width, need);
      await Promise.all(Array.from({ length: n }, () => replica.client.call("GET", "/actuator/health", { timeoutMs: 5000 }).catch(() => null)));
      if (n >= need) return;
    }
  }));
}
