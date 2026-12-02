// Preflight of the event-driven experiments. Two jobs, both built on the lesson that a loaded laptop makes single probes
// lie in both directions:
//
//   1. REACHABILITY (edge, Keycloak, PostgreSQL, Redis): direct HTTP / Prometheus / replica probes with generous timeouts
//      and several rounds. A service that is up but slow passes on a later round or a longer probe; only a failure that
//      persists through every round BLOCKS the run, and the reason lists what each probe saw.
//   2. PIPELINE IS REALLY STREAMING: a Debezium connector can report RUNNING (task RUNNING) while its replication slot is
//      NOT ACTIVE (observed after a Connect worker rebalance caused by CPU saturation). The check therefore reads the
//      connector status, the slot in pg_replication_slots, the consumer group's members and the replicas' own consumer
//      state, and says exactly what is wrong and what to do about it.
//
// The evaluation functions are pure (tested); the gathering functions only observe.
import net from "node:net";
import { sleep } from "../env.js";
import { CONNECTORS } from "./connect.js";
import { replicaRunning, cdcState } from "./helpers.js";

export const ROUNDS = 3;
export const ROUND_PAUSE_MS = 7000;

/** What each streaming need requires. Tokens used by the experiments' `streaming` field. */
export const STREAMING_NEEDS = Object.freeze({
  "cache-cdc": "Debezium connector otc-cache-cdc RUNNING with its slot dbz_cache_slot active, the consumer group cache-invalidation with members, every replica in mode CDC with its consumer running",
  "cache-consumer": "the consumer group cache-invalidation with members and every replica in mode CDC with its consumer running (Debezium is not needed: the experiment produces its own records)",
  "outbox-cdc": "Debezium connector otc-domain-outbox RUNNING with its slot dbz_outbox_slot active",
  "notif-consumer": "the consumer group notification-service with members and the notification-service listener running",
});

// ------------------------------------------------------------------------------------------ generic retry

/**
 * Runs `probe` (async, returns { ok, detail }) up to `rounds` times, `pauseMs` apart, stopping at the first success.
 * Returns { ok, rounds: [{ n, ok, detail }], detail }. A probe that throws counts as a failed round.
 */
export async function retrying(probe, { rounds = ROUNDS, pauseMs = ROUND_PAUSE_MS, sleepFn = sleep, signal } = {}) {
  const seen = [];
  for (let n = 1; n <= rounds; n++) {
    let r;
    try { r = await probe(n); } catch (err) { r = { ok: false, detail: `error: ${String(err?.message ?? err).slice(0, 120)}` }; }
    seen.push({ n, ok: Boolean(r?.ok), detail: r?.detail ?? "" });
    if (r?.ok) return { ok: true, rounds: seen, detail: r.detail ?? "" };
    if (n < rounds) { await sleepFn(pauseMs, signal); if (signal?.aborted) break; }
  }
  return { ok: false, rounds: seen, detail: seen.map((s) => `#${s.n}: ${s.detail}`).join("; ") };
}

// ------------------------------------------------------------------------------------------ probes

export async function httpProbe(url, timeoutMs = 8000, okStatus = (s) => s < 500) {
  const t0 = Date.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    await res.arrayBuffer().catch(() => {});
    return okStatus(res.status) ? { ok: true, detail: `HTTP ${res.status} in ${Date.now() - t0} ms` } : { ok: false, detail: `HTTP ${res.status}` };
  } catch (err) { return { ok: false, detail: err?.name === "TimeoutError" ? `no answer within ${timeoutMs} ms` : "connection refused or reset" }; }
}

export function tcpProbe(host, port, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok, detail) => { s.destroy(); resolve({ ok, detail }); };
    s.setTimeout(timeoutMs, () => done(false, `no TCP answer within ${timeoutMs} ms`));
    s.once("connect", () => done(true, "TCP connect ok"));
    s.once("error", () => done(false, "TCP connect refused"));
  });
}

/**
 * Edge, Keycloak, PostgreSQL and Redis. `probes` = { edge, keycloak, postgres, redis }, each async (round) => { ok, detail }.
 * Every service is retried independently for `rounds` rounds. Returns { ok, services: { name: { ok, detail, rounds } }, down: [] }.
 */
export async function checkReachable(probes, opts = {}) {
  const names = Object.keys(probes);
  const results = await Promise.all(names.map((n) => retrying(probes[n], opts)));
  const services = Object.fromEntries(names.map((n, i) => [n, { ok: results[i].ok, detail: results[i].detail, rounds: results[i].rounds.length }]));
  const down = names.filter((n) => !services[n].ok);
  return { ok: down.length === 0, services, down };
}

// ------------------------------------------------------------------------------------------ streaming evaluation (pure)

/**
 * `obs` = {
 *   connectors: { name: { state, tasks: [{state}] } | null },
 *   slots:      { slotName: { active: bool|null, source } },
 *   groups:     { groupName: { members: number|null } },
 *   replicas:   [{ name, mode: string|null, consumerRunning: bool|null }],
 *   notifListener: { running: bool|null } | null,
 * }   `needs` = list of STREAMING_NEEDS tokens.
 * Returns { ok, problems: [{ component, reason, remedy }], states: [{ component, state, observedBy }] }.
 */
export function evaluateStreaming(obs, needs) {
  const problems = [], states = [];
  const push = (component, reason, remedy) => problems.push({ component, reason, remedy });
  const restartConnect = "restart the Connect worker (docker restart of the project's kafka-connect container; the replication slot and its position are kept)";
  const connectorNeed = (token, name, slotName) => {
    const c = obs.connectors?.[name], slot = obs.slots?.[slotName];
    const taskStates = (c?.tasks ?? []).map((t) => t.state);
    if (!c) { push("debezium", `Kafka Connect does not report connector ${name} (REST unreachable or the connector is missing)`, "run scripts/events-up.sh and check that Kafka Connect answers on 127.0.0.1:8183"); states.push({ component: "debezium", state: "unknown", observedBy: `Connect REST status of ${name}: no answer` }); }
    else if (c.state !== "RUNNING" || taskStates.length === 0 || taskStates.some((s) => s !== "RUNNING")) {
      push("debezium", `connector ${name} is ${c.state}, tasks [${taskStates.join(", ") || "none"}]`, `resume the connector (PUT /connectors/${name}/resume on Kafka Connect), or ${restartConnect}`);
      states.push({ component: "debezium", state: c.state === "PAUSED" ? "paused" : "degraded", observedBy: `Connect REST status of ${name}` });
    } else if (slot?.active === false) {
      push("debezium", `connector ${name} reports RUNNING with task RUNNING but its replication slot ${slotName} is NOT active (the connector is not reading the WAL)`, restartConnect);
      states.push({ component: "debezium", state: "degraded", observedBy: `Connect REST says RUNNING, pg_replication_slots.active = false for ${slotName}` });
    } else if (slot?.active == null) {
      push("debezium", `the state of replication slot ${slotName} could not be read, so streaming cannot be confirmed`, "check that PostgreSQL answers and that the perf_ro role can read pg_replication_slots");
      states.push({ component: "debezium", state: "unknown", observedBy: `slot ${slotName}: not readable` });
    } else states.push({ component: "debezium", state: "running", observedBy: `Connect REST status of ${name} (connector and tasks RUNNING) and pg_replication_slots.active = true for ${slotName}` });
  };
  const groupNeed = (name) => {
    const g = obs.groups?.[name];
    if (!g || g.members == null) { push("consumer", `the members of consumer group ${name} could not be read`, "check that the Kafka broker answers (docker exec kafka-consumer-groups)"); states.push({ component: "consumer", state: "unknown", observedBy: `kafka-consumer-groups --describe ${name}: not readable` }); }
    else if (g.members < 1) { push("consumer", `consumer group ${name} has no members (its consumer is not connected to Kafka)`, name === "cache-invalidation" ? "check that the activity-service replicas run in invalidation mode CDC (ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC scripts/events-up.sh) and are healthy" : "check that notification-service is running and its listener RUNNING (scripts/events-up.sh)"); states.push({ component: "consumer", state: "stopped", observedBy: `kafka-consumer-groups --describe ${name}: no members` }); }
    else states.push({ component: "consumer", state: "running", observedBy: `kafka-consumer-groups --describe ${name}: ${g.members} consumer(s) assigned` });
  };
  const replicasNeed = () => {
    const rs = obs.replicas ?? [];
    if (!rs.length) { push("consumer", "no activity-service replica answered", "start the lab stack (scripts/perf-lab-up.sh) and scripts/events-up.sh"); return; }
    for (const r of rs) {
      if (r.mode !== "CDC") push("consumer", `${r.name} runs in invalidation mode ${r.mode ?? "(no answer)"}, not CDC`, "ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC scripts/events-up.sh");
      else if (r.consumerRunning === false) push("consumer", `${r.name}: the CDC listener container is not running (otc_cdc_consumer_running = 0)`, "restart the replica or check its log for a Kafka connection failure");
    }
  };
  for (const token of needs ?? []) {
    if (token === "cache-cdc") { connectorNeed(token, "otc-cache-cdc", "dbz_cache_slot"); groupNeed("cache-invalidation"); replicasNeed(); }
    else if (token === "cache-consumer") { groupNeed("cache-invalidation"); replicasNeed(); }
    else if (token === "outbox-cdc") connectorNeed(token, "otc-domain-outbox", "dbz_outbox_slot");
    else if (token === "notif-consumer") {
      groupNeed("notification-service");
      if (!obs.notifListener || obs.notifListener.running == null) push("consumer", "the notification-service listener state could not be read", "start notification-service (scripts/events-up.sh)");
      else if (obs.notifListener.running !== true) push("consumer", "the notification-service listener is not running", "resume it or restart notification-service");
    }
  }
  return { ok: problems.length === 0, problems, states };
}

export function describeProblems(problems) {
  return problems.map((p) => `${p.component}: ${p.reason}. Remedy: ${p.remedy}`).join(" | ");
}

// ------------------------------------------------------------------------------------------ streaming observation

/** Reads everything evaluateStreaming needs, once. Every sub-read is bounded; a failed read is null, never a guess. */
export async function observeStreaming(ctx, needs) {
  const ed = ctx.ed, want = new Set(needs ?? []);
  const wantConnector = (n) => (n === "otc-cache-cdc" ? want.has("cache-cdc") : want.has("outbox-cdc"));
  const obs = { connectors: {}, slots: {}, groups: {}, replicas: [], notifListener: null };
  const jobs = [];
  for (const name of CONNECTORS) if (wantConnector(name)) jobs.push(ed.connect.status(name, 6000).then((s) => { obs.connectors[name] = s; }).catch(() => { obs.connectors[name] = null; }));
  const slotNames = [["otc-cache-cdc", "dbz_cache_slot"], ["otc-domain-outbox", "dbz_outbox_slot"]];
  for (const [c, slot] of slotNames) if (wantConnector(c)) jobs.push((async () => {
    let active = null, source = "pg_replication_slots";
    try { const s = await ed.pgx.slot(slot, 60_000); if (s) active = s.active; } catch { /* fall back to the exporter */ }
    if (active === null) { source = "postgres-exporter pg_cdc_slot_active via Prometheus"; const v = ed.prom.scalar(await ed.prom.instant("slotActive", slot)); active = v === null ? null : v === 1; }
    obs.slots[slot] = { active, source };
  })());
  const groups = [];
  if (want.has("cache-cdc") || want.has("cache-consumer")) groups.push("cache-invalidation");
  if (want.has("notif-consumer")) groups.push("notification-service");
  for (const g of groups) jobs.push((async () => {
    try { const d = await ed.kafka.describeGroup(g); obs.groups[g] = { members: d.ok ? new Set(d.rows.filter((r) => r.consumerId && r.consumerId !== "-").map((r) => r.consumerId)).size : null }; }
    catch { obs.groups[g] = { members: null }; }
  })());
  if (want.has("cache-cdc") || want.has("cache-consumer")) jobs.push((async () => {
    const reps = ctx.cl?.active?.() ?? [];
    obs.replicas = await Promise.all(reps.map(async (r) => {
      const [st, running] = await Promise.all([cdcState(ctx.cfg, r), replicaRunning(r.url)]);
      return { name: r.name, mode: st?.invalidationMode ?? null, consumerRunning: running };
    }));
  })());
  if (want.has("notif-consumer")) jobs.push((async () => {
    const s = await ed.notif.state(8000);
    obs.notifListener = s.status === 200 ? { running: s.json?.listener?.running ?? null } : null;
  })());
  await Promise.all(jobs);
  return obs;
}

/** Appends one observed state to the `components` timeline of the result (created on first use). */
export function recordComponent(rec, component, state, observedBy, note) {
  let c = rec.components.find((x) => x.component === component);
  if (!c) { c = { component, timeline: [], note: note ?? "state is what was OBSERVED, never inferred from the container being up" }; rec.components.push(c); }
  const last = c.timeline[c.timeline.length - 1];
  if (last && last.state === state && last.observedBy === observedBy) return;
  c.timeline.push({ at: new Date().toISOString(), state, observedBy });
}

/**
 * The preflight of one run: observe, evaluate, retry up to `rounds` times (a connector in the middle of a restart gets a
 * few seconds to settle), record the observed states, and return { ok, problems, attempts }.
 */
export async function ensureStreaming(ctx, needs, opts = {}) {
  if (!needs?.length) return { ok: true, problems: [], attempts: 0 };
  let last = null, n = 0;
  const r = await retrying(async () => {
    n++;
    const obs = await observeStreaming(ctx, needs);
    last = evaluateStreaming(obs, needs);
    return { ok: last.ok, detail: last.ok ? "streaming" : describeProblems(last.problems) };
  }, opts);
  for (const s of last?.states ?? []) recordComponent(ctx.ed.rec, s.component, s.state, s.observedBy);
  return { ok: r.ok, problems: last?.problems ?? [], attempts: n, detail: r.detail };
}
