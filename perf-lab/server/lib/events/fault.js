// Shared pieces of the fault-injection experiments (E05-E08, E12-E14, E17): safe limits, group-lag arithmetic,
// observation helpers for the two allowlisted components, and the restoration that every experiment runs in a
// `finally`. The pure functions are tested; the async ones only observe or use the allowlisted modules.
import { randomUUID } from "node:crypto";
import { sleep } from "../env.js";
import { CONNECTORS } from "./connect.js";
import { partitionFor } from "./kafka.js";
import { ensureStreaming, recordComponent } from "./preflight.js";

export const MIB = 1024 * 1024;
/** Outages end immediately when a slot retains more WAL than this (the server-side cap is 2 GB; the lab never goes near it). */
export const SAFE_WAL_BYTES = 256 * MIB;
export const walUnsafe = (retainedBytes, limit = SAFE_WAL_BYTES) => Number.isFinite(retainedBytes) && retainedBytes > limit;

/** The lag of one partition row: a partition without a committed offset will be read from the beginning (auto.offset.reset=earliest). */
export const effectiveLag = (row) => (row.lag !== null && row.lag !== undefined ? row.lag : (row.logEnd ?? 0) - (row.current ?? 0));
/** Sum of the lag of the rows of one topic: { total, partitions, members }. */
export function groupLag(rows, topic) {
  const mine = rows.filter((r) => r.topic === topic);
  return { total: mine.reduce((a, r) => a + Math.max(0, effectiveLag(r)), 0), partitions: mine.length, members: new Set(mine.map((r) => r.consumerId).filter((c) => c && c !== "-")).size };
}

/** Peak, first and last value of a series of [iso, value] points (null values ignored). */
export function peakOf(points) {
  const v = points.map((p) => p[1]).filter((x) => Number.isFinite(x));
  return v.length ? { peak: Math.max(...v), first: v[0], last: v[v.length - 1], n: v.length } : null;
}

/** Slot lag counts as released when the confirmed-flush distance is back near its baseline (64 KiB of slack: the heartbeat emits a message every 10 s). */
export const WAL_RELEASE_SLACK = 64 * 1024;
export const walReleased = (lagBytes, baselineLagBytes = 0) => Number.isFinite(lagBytes) && lagBytes <= Math.max(WAL_RELEASE_SLACK, 2 * (baselineLagBytes ?? 0));

/** A fresh registration id whose Kafka key lands on `partition` (the DefaultPartitioner, murmur2); bounded search. */
export function idForPartition(partition, partitions = 3, tries = 500, gen = randomUUID) {
  for (let i = 0; i < tries; i++) { const id = gen(); if (partitionFor(id, partitions) === partition) return id; }
  return null;
}

/** Parses the DLT records of a read into [{ key, value, partition, offset, headers, exceptionClass, originalTopic, originalPartition, synthetic }]. Pure; tested. */
export function dltView(records) {
  return records.map((r) => ({
    key: r.key, value: r.value, partition: r.partition, offset: r.offset, timestamp: r.timestamp, headers: r.headers, json: r.json,
    // The listener wraps every failure in ListenerExecutionFailedException; the root cause is in the -cause- header.
    exceptionClass: (r.headers["kafka_dlt-exception-cause-fqcn"] ?? r.headers["kafka_dlt-exception-fqcn"] ?? "").split(".").pop() || null,
    wrapperClass: (r.headers["kafka_dlt-exception-fqcn"] ?? "").split(".").pop() || null,
    originalTopic: r.headers["kafka_dlt-original-topic"] ?? null,
    originalPartition: r.headers["kafka_dlt-original-partition"] ?? null,
    synthetic: r.headers["x-lab-synthetic"] === "true",
  }));
}

export const delta = (a, b, k) => (a && b && a[k] !== undefined && b[k] !== undefined ? b[k] - a[k] : null);

/** A faultInjection[] entry; `recovered()` stamps recoveredAt. */
export function faultEntry(rec, { component, action, mechanism }) {
  const e = { component, action, at: new Date().toISOString(), mechanism, recoveredAt: null };
  rec.faultInjection.push(e);
  return { entry: e, recovered: () => { e.recoveredAt = new Date().toISOString(); } };
}

// ------------------------------------------------------------------------------------------ observation

/** Polls the notification-service lab state until it answers with a running listener and the group has a member. */
export async function waitNotifReady(ctx, { timeoutMs = 300_000, everyMs = 1000 } = {}) {
  const t0 = Date.now(); let firstAnswerAt = null;
  while (Date.now() - t0 < timeoutMs && !ctx.stopped) {
    const s = await ctx.ed.notif.state(3000);
    if (s.status === 200) {
      if (firstAnswerAt === null) firstAnswerAt = Date.now();
      if (s.json?.listener?.running === true) {
        let members = null;
        try { const d = await ctx.ed.kafka.describeGroup("notification-service"); members = groupLag(d.rows, "events.Registration").members; } catch { /* retried next round */ }
        if (members >= 1) return { ok: true, readyAtMs: Date.now(), firstAnswerAtMs: firstAnswerAt, waitedMs: Date.now() - t0, state: s.json };
      }
    }
    await sleep(everyMs, ctx.signal);
  }
  return { ok: false, readyAtMs: null, firstAnswerAtMs: firstAnswerAt, waitedMs: Date.now() - t0, state: null };
}

/** Waits until the Connect REST answers and both connectors are RUNNING with RUNNING tasks. */
export async function waitConnectorsRunning(ctx, { timeoutMs = 240_000, everyMs = 2000 } = {}) {
  const t0 = Date.now(); let last = {};
  while (Date.now() - t0 < timeoutMs && !ctx.stopped) {
    last = {};
    for (const c of CONNECTORS) last[c] = await ctx.ed.connect.status(c, 4000);
    const ok = CONNECTORS.every((c) => last[c]?.state === "RUNNING" && last[c].tasks.length > 0 && last[c].tasks.every((t) => t.state === "RUNNING"));
    if (ok) return { ok: true, readyAtMs: Date.now(), waitedMs: Date.now() - t0, status: last };
    await sleep(everyMs, ctx.signal);
  }
  return { ok: false, readyAtMs: null, waitedMs: Date.now() - t0, status: last };
}

/**
 * Brings the stack back to its normal state, whatever an experiment did: kafka-connect and notification-service
 * running (started or unpaused), connectors RUNNING (resumed or restarted), faults disarmed, the listener resumed.
 * Returns a list of things it had to repair or could not repair (empty = nothing was needed). Never throws.
 */
export async function restoreStack(ctx, { wait = true } = {}) {
  const ed = ctx.ed, notes = [];
  const safe = async (label, fn) => { try { return await fn(); } catch (err) { notes.push(`${label}: ${String(err.message).slice(0, 100)}`); return null; } };
  for (const svc of ["kafka-connect", "notification-service"]) {
    const st = await safe(`${svc} inspect`, () => ed.compose.inspect(svc));
    if (!st) continue;
    if (st.status === "paused") { notes.push(`${svc} was paused: unpaused`); await safe(`${svc} unpause`, () => ed.compose.act(svc, "unpause")); }
    else if (st.status !== "running" && st.status !== "restarting") { notes.push(`${svc} was ${st.status}: started`); await safe(`${svc} start`, () => ed.compose.act(svc, "start")); }
  }
  if (!wait) return notes;
  if (await safe("connect reachable", async () => { for (let i = 0; i < 90 && !ctx.stopped; i++) { if (await ed.connect.reachable()) return true; await sleep(2000, ctx.signal); } return false; })) {
    for (const c of CONNECTORS) {
      const s = await safe(`${c} status`, () => ed.connect.status(c, 6000));
      if (s?.state === "PAUSED" || s?.tasks?.some((t) => t.state === "PAUSED")) { notes.push(`${c} was PAUSED: resumed`); await safe(`${c} resume`, () => ed.connect.act(c, "resume")); }
      else if (s && (s.state === "FAILED" || s.tasks.some((t) => t.state === "FAILED"))) { notes.push(`${c} was FAILED: restarted`); await safe(`${c} restart`, () => ed.connect.act(c, "restart")); }
    }
  } else notes.push("Kafka Connect REST did not answer after the restoration attempt");
  const ready = await safe("notification-service ready", () => waitNotifReady(ctx, { timeoutMs: 300_000 }));
  if (!ready?.ok) notes.push("notification-service did not become ready after the restoration attempt");
  else {
    if (ready.state?.fault?.mode && ready.state.fault.mode !== "NONE") { notes.push(`a ${ready.state.fault.mode} fault was still armed: disarmed`); await safe("disarm", () => ed.notif.faults("NONE", 1)); }
    if (ready.state?.listener?.state === "PAUSED") { notes.push("the consumer listener was paused: resumed"); await safe("resume", () => ed.notif.resume()); }
  }
  await safe("connectors running", () => waitConnectorsRunning(ctx, { timeoutMs: 240_000 }));
  return notes;
}

/** The full 'really streaming' check after a recovery, with its own patience (rounds x pause). Records the observed states. */
export async function awaitStreaming(ctx, needs, { rounds = 20, pauseMs = 6000 } = {}) {
  return ensureStreaming(ctx, needs, { rounds, pauseMs, signal: ctx.signal });
}

export { recordComponent };
