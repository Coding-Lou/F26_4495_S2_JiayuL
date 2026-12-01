// Shared pieces of the cache scenarios (C01-C12).
import { inv } from "../lib/verifier.js";
import { sleep } from "../lib/env.js";
import { dbEvidence } from "../lib/cachelab.js";

export const at = () => new Date().toISOString();

export const SRC = Object.freeze({
  counters: "Application counters (per-replica before/after delta)",
  state: "Replica lab state endpoint (L1, L2, fence)",
  pg: "PostgreSQL (read-only query)",
  pgstat: "PostgreSQL statistics (pg_stat_user_tables)",
  http: "HTTP responses",
  test: "Maven surefire report (focused test)",
  admission: "Registration API (admission)",
});

export const READCACHE = "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache";
export const TESTS = "Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/readcache";
export const CACHE_FILES = {
  orchestrator: `${READCACHE}/EventDetailCache.java`,
  l1: `${READCACHE}/CaffeineEventCache.java`,
  l2: `${READCACHE}/RedisReadCache.java`,
  origin: `${READCACHE}/EventOriginLoader.java`,
  singleFlight: `${READCACHE}/LocalSingleFlight.java`,
  l0: `${READCACHE}/RequestScopedCache.java`,
  relay: `${READCACHE}/CacheInvalidationRelay.java`,
  subscriber: `${READCACHE}/CacheInvalidationSubscriber.java`,
  reconciler: `${READCACHE}/L1Reconciler.java`,
  populate: "Project/Backend/activity-service/src/main/resources/redis/readcache/rc-populate.lua",
  invalidate: "Project/Backend/activity-service/src/main/resources/redis/readcache/rc-invalidate.lua",
  unlock: "Project/Backend/activity-service/src/main/resources/redis/readcache/rc-unlock.lua",
  migration: "Project/Backend/activity-service/src/main/resources/db/migration/V4__event_revision_and_cache_outbox.sql",
  lab: "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/CacheLabController.java",
};

export const CACHE_LIMITATIONS = [
  "Single-machine run: the lab, the Docker VM, both activity-service replicas, PostgreSQL (amd64 emulation on Apple Silicon), Redis and Keycloak share one laptop. Numbers characterise this machine, not production scale.",
  "The activity-service JVMs run with -Xmx512m, SerialGC and C1-only compilation (-XX:TieredStopAtLevel=1) as configured for the Local Demo; peak throughput is therefore lower than a tuned deployment.",
  "Every counter is cumulative per replica process; each figure is a before/after difference taken around the measured phase, never an absolute reading.",
  "Latency is measured by the lab client (time to the complete response on loopback) and uses nearest-rank percentiles over the observed samples.",
  "Database-side evidence is the difference of pg_stat_user_tables seq_scan + idx_scan of group_events; PostgreSQL statistics are flushed with a delay, so that figure is read until stable and compared with a small tolerance for background scrapes.",
];

export const meta = (rows) => rows.map(([id, name, expected]) => ({ id, name, expected }));
/** Builds an invariant entry stamped with the evaluation time. */
export const I = (id, name, expected, observed, result, source) => inv(id, name, expected, observed, result, source, at());
export const verdict = (ok, unknown = false) => (unknown ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL");
export const pct = (x) => (x === null || x === undefined ? "N/A" : `${x} %`);

/** Evidence invariant for the database-side count of a set of phases. */
export function dbInvariant(phases) {
  const ev = phases.filter((p) => p.db);
  const exp = "group_events table scans = application origin loads + measured background (needs >= 20 loads to be resolvable)";
  if (!ev.length) return I("DB_EVIDENCE", "Database confirms the origin-load count", exp, "no phase had a database reading", "NOT RUN", SRC.pgstat);
  const obs = ev.map((p) => `${p.label}: ${p.db.note}`).join(" | ");
  const results = ev.map((p) => p.db.result);
  const result = results.includes("INCONCLUSIVE") ? "INCONCLUSIVE" : results.includes("PASS") ? "PASS" : "NOT RUN";
  return I("DB_EVIDENCE", "Database confirms the origin-load count", exp, obs.length > 600 ? `${obs.slice(0, 600)}...` : obs, result, SRC.pgstat);
}

export const bodyOk = (res, ev, status = "OPEN") => res.status === 200 && res.json?.id === ev.id && res.json?.status === status;

/** Waits (bounded) for a lab state predicate on one replica. Returns the state or null on timeout. */
export async function awaitState(ctx, replica, id, pred, timeoutMs = 8000, everyMs = 25) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs && !ctx.stopped) {
    const s = await ctx.cl.state(replica, id);
    if (s && pred(s)) return { state: s, ms: Date.now() - t0 };
    await sleep(everyMs, ctx.signal);
  }
  return null;
}

/** Joins as a synthetic user and returns the HTTP answer: proves admission still decides on its own authority. */
export async function joinOnce(ctx, ev) {
  if (!ctx.participants.length) { await ctx.provisionUsers(1); await ctx.fetchParticipants(1); }
  const { res } = await ctx.join(ctx.participants[0], ev, { track: false });
  return res;
}

export const spread = (ctx, n) => {
  const reps = ctx.params.instances === 2 ? ctx.cl.active() : [ctx.cl.replicas[0]];
  return Array.from({ length: n }, (_, i) => reps[i % reps.length]);
};

export { dbEvidence };
