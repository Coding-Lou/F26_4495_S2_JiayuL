// Pieces shared by the E-series experiments: result accumulator, latency summaries, clock-offset estimate,
// per-replica CDC counters and Prometheus timers, bounded polling. Pure helpers are exported for the node tests.
import { summarize } from "../stats.js";
import { sleep } from "../env.js";
import { parseProm } from "../metrics.js";

export const iso = (ms) => (ms === null || ms === undefined || !Number.isFinite(ms) ? null : new Date(ms).toISOString());

/** { n, p50, p95, p99, max } of the samples, or null when there are none (shown as "not measured"). */
export function lat(values) {
  const s = summarize(values.filter((x) => Number.isFinite(x)));
  return s ? { n: s.count, p50: s.p50, p95: s.p95, p99: s.p99, max: s.max } : null;
}

export const KPI_KEYS = ["httpAccepted", "redisAdmitted", "confirmedRegistrations", "expectedLogicalEvents", "committedOutboxRows", "physicalKafkaRecords", "uniqueLogicalEvents", "inboxRows", "businessEffects", "duplicateDeliveries", "missingEvents", "dltRecords", "peakConsumerLag", "recoverySeconds", "cdcCapturedEvents", "fenceAdvancements", "staleRejected"];
export const LATENCY_KEYS = ["commitToCdc", "cdcToKafka", "kafkaToConsumer", "consumerToEffect", "commitToFence", "endToEnd"];

/** The `events` object of the result, every value null until measured (schema: EVENTS_RESULT_SCHEMA.md). */
export function newEventsRecord({ experiment, pipelines, highlight, variant = "default" }) {
  return {
    experiment, pipelines, architectureHighlight: highlight, variant,
    kpis: Object.fromEntries(KPI_KEYS.map((k) => [k, null])),
    latencyMs: { ...Object.fromEntries(LATENCY_KEYS.map((k) => [k, null])), semantics: "no latency was measured in this experiment" },
    trace: [], components: [], series: [], comparison: null, expectedVsObserved: [], faultInjection: [], observationWindow: null, alerts: [], notes: [],
  };
}

export const stage = (name, atMs, source, note = "", extra = {}) => ({ stage: name, at: iso(atMs), source: atMs === null || atMs === undefined ? "unavailable" : source, note, ...extra });

/** Clock offset estimate: serverMs - localMs from the smallest-RTT sample. `samples` = [{ t0, t1, serverNowMs }]. */
export function clockOffset(samples) {
  const ok = samples.filter((s) => Number.isFinite(s.serverNowMs) && s.t1 >= s.t0);
  if (!ok.length) return null;
  const best = ok.reduce((a, b) => (b.t1 - b.t0 < a.t1 - a.t0 ? b : a));
  return { offsetMs: Math.round(best.serverNowMs - (best.t0 + best.t1) / 2), uncertaintyMs: Math.ceil((best.t1 - best.t0) / 2), samples: ok.length };
}

export async function measureClockOffset(cfg, replica, n = 7) {
  const samples = [];
  for (let i = 0; i < n; i++) {
    const t0 = Date.now();
    try {
      const res = await fetch(`${replica.url}/internal/perf-lab/events/clock`, { headers: { "X-Perf-Lab-Key": cfg.faultKey }, signal: AbortSignal.timeout(4000) });
      const t1 = Date.now();
      if (res.ok) samples.push({ t0, t1, serverNowMs: (await res.json()).nowMs });
    } catch { /* a missed sample */ }
  }
  return clockOffset(samples);
}

export async function cdcState(cfg, replica) {
  try {
    const res = await fetch(`${replica.url}/internal/perf-lab/events/cdc/state`, { headers: { "X-Perf-Lab-Key": cfg.faultKey }, signal: AbortSignal.timeout(5000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** otc_cdc_consumer_running of one replica (url = its base URL): true while the listener container is running, null when unreadable. */
export async function replicaRunning(url, timeoutMs = 4000) {
  try {
    const res = await fetch(`${url}/actuator/prometheus`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const m = (await res.text()).match(/^otc_cdc_consumer_running(?:\{[^}]*\})?\s+(\S+)/m);
    return m ? Number(m[1]) === 1 : null;
  } catch { return null; }
}

/** Timers and counters of one replica's actuator Prometheus endpoint relevant to the CDC path. */
export function digestCdc(samples) {
  const pick = (name, where = () => true) => samples.filter((s) => s.name === name && where(s.labels));
  const timer = (base) => ({ count: pick(`${base}_seconds_count`)[0]?.value ?? null, sumSec: pick(`${base}_seconds_sum`)[0]?.value ?? null });
  const rec = {};
  for (const s of pick("otc_cdc_records_total")) rec[`${s.labels.op}/${s.labels.outcome}`] = s.value;
  return {
    commitToReceived: timer("otc_cdc_latency_commit_to_received"), commitToFence: timer("otc_cdc_latency_commit_to_fence"), invalidationLag: timer("otc_cache_invalidation_lag"),
    records: rec, processedPubsub: pick("otc_cache_invalidation_processed_total", (l) => l.source === "pubsub")[0]?.value ?? null, processedCdc: pick("otc_cache_invalidation_processed_total", (l) => l.source === "cdc")[0]?.value ?? null,
    failures: pick("otc_cdc_failures_total").reduce((a, s) => a + s.value, 0),
  };
}
export async function promDigest(replica) {
  try {
    const res = await fetch(`${replica.url}/actuator/prometheus`, { signal: AbortSignal.timeout(5000) });
    return res.ok ? digestCdc(parseProm(await res.text())) : null;
  } catch { return null; }
}
/** Mean of the timer increments in ms when exactly `expect` samples were added between two digests (else null: not isolated). */
export function isolatedTimerMs(a, b, key, expect = 1) {
  if (!a || !b || a[key].count === null || b[key].count === null) return null;
  const dn = b[key].count - a[key].count;
  if (dn !== expect) return null;
  return Math.round(((b[key].sumSec - a[key].sumSec) / dn) * 1000 * 10) / 10;
}

/** Polls `fn` (returns a truthy result to stop) every `everyMs` until `timeoutMs`. Returns { value, ms } or null on timeout. */
export async function until(fn, { timeoutMs = 20_000, everyMs = 30, signal } = {}) {
  const t0 = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return { value, ms: Date.now() - t0 };
    if (Date.now() - t0 >= timeoutMs || signal?.aborted) return null;
    await sleep(everyMs, signal);
  }
}

/** The L1 of a replica no longer serves a revision older than `rev` (entry absent, or revision/watermark at least `rev`). */
export function l1Invalidated(state, rev) {
  if (!state?.l1) return false;
  return (state.l1.watermark ?? 0) >= rev || state.l1.present === false || (state.l1.revision ?? 0) >= rev;
}
export const fenceOf = (state) => state?.l2?.fence ?? null;

/** Debezium-shaped synthetic change record of group_events (same fields as the real captured samples). */
export function syntheticChange({ id, before, after, tsMs }) {
  const row = (rev) => ({ id, capacity: 50, status: "OPEN", updated_at: new Date(tsMs).toISOString(), seats_taken: 0, revision: rev });
  return {
    key: JSON.stringify({ id }),
    value: JSON.stringify({ before: row(before), after: row(after), source: { version: "3.5.2.Final", connector: "postgresql", name: "otc", ts_ms: tsMs, snapshot: "false", db: "activity_db", schema: "public", table: "group_events" }, transaction: null, op: "u", ts_ms: tsMs }),
  };
}
