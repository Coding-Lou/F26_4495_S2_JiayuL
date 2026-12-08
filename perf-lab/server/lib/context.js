// Run context handed to scenarios: the only way a scenario touches the system under test. It wraps the
// allowlisted operations (admin API for events, join / status / cancel through the edge, read-only
// verification, the three fault modes) and records every join so that KPIs come from measured responses.
import { performance } from "node:perf_hooks";
import { makeClient, HttpStats, burst, trackFulfilment, runPool } from "./load.js";
import { PATH, createEvent, cancelEvent, firstTrailId } from "./api.js";
import { adminTokenFor, fetchTokens, ensureUsers } from "./keycloak.js";
import { summarize } from "./stats.js";
import { sleep } from "./env.js";

export function createContext({ cfg, runId, params, deps, signal, hooks }) {
  const client = makeClient(cfg.apiBase, { maxSockets: 1300 });
  const stats = new HttpStats();
  let adminCache = null;
  let trailId = null;

  const ctx = {
    cfg, runId, params, client, stats, deps, signal,
    events: [],
    participants: [],
    joins: [],
    acceptedBy: new Map(),            // eventId -> Set(participant id) accepted by 202/200
    uncertain: [],                    // joins with an infrastructure error (outcome unknown)
    trackers: [],
    trackedKeys: new Set(),
    fulfilment: null,
    timeline: [],
    limitations: [],
    observations: [],
    gaps: [],
    extra: {},
    get stopped() { return signal.aborted; },
    log: (level, message) => hooks.log(level, message),
    progress: (phase, done, total, message) => hooks.progress(phase, done, total, message),
    kpi: (partial) => hooks.kpi(partial),
    cleanups: [],
    onCleanup(fn) { ctx.cleanups.push(fn); },
    mark(event) { ctx.timeline.push({ t: Date.now() - (ctx.t0 ?? Date.now()), event }); ctx.log("info", event); },
    limitation(text) { if (!ctx.limitations.includes(text)) ctx.limitations.push(text); },
    observe(text) { ctx.observations.push(text); ctx.log("info", text); },
    gap(text) { ctx.gaps.push(text); ctx.log("warn", `measurement gap: ${text}`); },
    sleep: (ms) => sleep(ms, signal),
  };

  ctx.adminToken = async () => {
    if (!adminCache || adminCache.expiresAt - Date.now() < 60_000) {
      // A loaded Keycloak (or one whose database session was just restarted) can answer 5xx once: three attempts, 4 s apart.
      let last;
      for (let i = 1; i <= 3; i++) {
        try { adminCache = await adminTokenFor(cfg); last = null; break; } catch (err) { last = err; if (i < 3) await sleep(4000, signal); }
      }
      if (last) throw last;
    }
    return adminCache.accessToken;
  };

  ctx.provisionUsers = async (n) => {
    ctx.progress("PREPARING TEST DATA", 0, n, `Ensuring ${n} Keycloak user(s) ${cfg.userPrefix}0001..`);
    const r = await ensureUsers(cfg, n, { signal, onProgress: (d, t) => ctx.progress("PREPARING TEST DATA", d, t, "Creating missing synthetic users") });
    ctx.log("info", `users: ${r.created} created, ${r.reused} reused`);
    return r;
  };

  /** Tokens are fetched right before the measured phase (they live 300 s). Participants keep ids perf-lab-NNNN only. */
  ctx.fetchParticipants = async (count, from = 1) => {
    const t0 = Date.now();
    const list = await fetchTokens(cfg, from, from + count - 1, { signal, concurrency: 16, onProgress: (d, t) => ctx.progress("WARMING UP", d, t, "Fetching access tokens") });
    ctx.participants.push(...list);
    ctx.extra.tokenFetchMs = Date.now() - t0;
    ctx.tokensFetchedAt = Date.now();
    return list;
  };

  ctx.newEvent = async (opts) => {
    if (!trailId) trailId = await firstTrailId(client);
    const ev = await createEvent(client, await ctx.adminToken(), trailId, { runId, ...opts });
    const rec = { ...ev, createdAt: Date.now(), times: { opensIn: opts.opensIn ?? -3_600_000, closesIn: opts.closesIn ?? 6 * 3_600_000 } };
    ctx.events.push(rec);
    ctx.log("info", `event "${opts.label}" created (capacity ${opts.capacity})`);
    return rec;
  };

  ctx.cancelEvent = async (ev) => cancelEvent(client, await ctx.adminToken(), ev.id);

  ctx.acceptedSet = (ev) => { if (!ctx.acceptedBy.has(ev.id)) ctx.acceptedBy.set(ev.id, new Set()); return ctx.acceptedBy.get(ev.id); };

  /** Records one join response (already counted in `stats`). Returns the record. */
  ctx.recordJoin = (p, ev, res, { track = true } = {}) => {
    const rec = { p, ev, status: res.status, code: res.code, kind: res.kind, ms: res.ms, state: res.json?.status ?? null, joinedAt: performance.now() };
    ctx.joins.push(rec);
    if (res.kind === "accepted") {
      ctx.acceptedSet(ev).add(p.id);
      if (track && res.json?.status === "QUEUED" && !ctx.trackedKeys.has(`${ev.id}/${p.id}`)) { ctx.trackedKeys.add(`${ev.id}/${p.id}`); ctx.startTracking(rec); }
    } else if (res.kind === "infra") ctx.uncertain.push(rec);
    return rec;
  };

  const trackCap = 100;
  ctx.startTracking = (rec) => {
    if (ctx.trackers.length >= trackCap) { ctx.extra.trackingTruncated = true; return; }
    const item = { token: rec.p.token, eventId: rec.ev.id, joinedAt: rec.joinedAt, pid: rec.p.id };
    ctx.trackers.push(item);
    item.done = trackFulfilment(client, [item], { intervalMs: ctx.trackInterval ?? 150, deadlineMs: 90_000, concurrency: 1, signal });
  };

  ctx.join = async (p, ev, opts) => {
    stats.begin();
    const res = await client.prepare("POST", PATH.join(ev.id), { token: p.token, timeoutMs: 20_000 }).send();
    res.kind = stats.end(res);
    return { res, rec: ctx.recordJoin(p, ev, res, opts) };
  };

  /** Synchronised burst of joins; pairs = [{p, ev}]. Fulfilment tracking starts as each response arrives. */
  ctx.joinBurst = async (pairs, { warm = true } = {}) => {
    if (warm) await client.warm(Math.min(pairs.length, 1200));
    const specs = pairs.map(({ p, ev }) => ({ method: "POST", path: PATH.join(ev.id), token: p.token }));
    const out = await burst(stats, client, specs, { onEach: (res, i) => ctx.recordJoin(pairs[i].p, pairs[i].ev, res) });
    ctx.extra.burst = { requests: pairs.length, peakInFlight: out.peakInFlight, spreadMs: out.spreadMs, releaseLoopMs: out.releaseMs };
    return out;
  };

  /** Resolve joins whose outcome is unknown (5xx / timeout) through the status API; never assume. */
  ctx.resolveUncertain = async () => {
    if (!ctx.uncertain.length) return { resolved: 0, admitted: 0 };
    let admitted = 0;
    await runPool(ctx.uncertain, 20, async (rec) => {
      const r = await client.call("GET", PATH.me(rec.ev.id), { token: rec.p.token });
      if (r.status === 200 && r.json?.status && r.json.status !== "NOT_REGISTERED") { ctx.acceptedSet(rec.ev).add(rec.p.id); admitted++; rec.resolvedAdmitted = true; }
      else if (r.status !== 200) ctx.gap(`status of an uncertain join could not be read (HTTP ${r.status})`);
    });
    ctx.observe(`${ctx.uncertain.length} join(s) ended in a timeout/5xx; the status API shows ${admitted} of them were admitted`);
    return { resolved: ctx.uncertain.length, admitted };
  };

  ctx.finishTracking = async () => {
    const all = await Promise.all(ctx.trackers.map((t) => t.done));
    const lat = [], states = {}, reasons = {};
    let unresolved = 0, polls = 0;
    for (const r of all) {
      lat.push(...r.latenciesMs); unresolved += r.unresolved; polls += r.polls;
      for (const [k, v] of Object.entries(r.states)) states[k] = (states[k] ?? 0) + v;
      for (const [k, v] of Object.entries(r.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
    }
    ctx.fulfilment = { tracked: ctx.trackers.length, unresolved, polls, states, reasons, ms: summarize(lat), intervalMs: ctx.trackInterval ?? 150 };
    ctx.limitation(`Fulfilment latency is measured client-side by polling GET .../registrations/me every ~${ctx.trackInterval ?? 150} ms for up to ${trackCap} accepted participants per run; resolution is therefore about the polling interval plus one status request (tens of ms), and the first observation of a terminal state is an upper bound of the true commit time.`);
    if (ctx.extra.trackingTruncated) ctx.limitation(`Only the first ${trackCap} accepted participants were tracked for fulfilment latency; the others were verified in aggregate through PostgreSQL and Redis.`);
    return ctx.fulfilment;
  };

  ctx.status = (p, ev) => client.call("GET", PATH.me(ev.id), { token: p.token });
  ctx.cancelRegistration = (p, ev) => client.call("DELETE", PATH.join(ev.id), { token: p.token });
  ctx.destroy = () => client.destroy();
  ctx.trackInterval = 150;
  return ctx;
}
