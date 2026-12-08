// E16: sustained throughput of the registration and the metadata-update workloads through the whole event pipeline.
import os from "node:os";
import { performance } from "node:perf_hooks";
import { num } from "../lib/params.js";
import { lat, stage, until, iso, cdcState, promDigest } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { groupLag, SAFE_WAL_BYTES, MIB } from "../lib/events/fault.js";
import { makeHostStats, summariseStats } from "../lib/events/hoststats.js";
import { median, mean, flattenMetrics } from "../lib/events/compare.js";
import { fetchParticipantsRetry, I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence, envelope, CDC_TOPIC, REG_TOPIC, handledTotal } from "./events-common.js";

const common = { kind: "events", group: "events" };
const sel = (name, label, def, options) => ({ name, label, type: "select", default: def, options });
const LOAD_ABORT = 14, LOAD_CALM = 8;
const r1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const sum = (a) => a.reduce((x, y) => x + y, 0);

/** The rates of a preset name ("5,10,20" -> [5, 10, 20]). Pure; tested. */
export function ratesOf(preset) { return String(preset).split(",").map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n >= 1 && n <= 40); }

/**
 * Open-loop schedule bookkeeping: the lateness of every scheduled start and the number of ticks that could not be
 * started because `cap` operations were still in flight (dropped iterations). Pure; tested.
 */
export function scheduleSummary(latenessMs, dropped, intervalMs) {
  const v = latenessMs.filter((x) => Number.isFinite(x));
  const lateStarts = v.filter((x) => x > intervalMs).length;
  return { ticks: v.length + dropped, started: v.length, dropped, lateStarts, maxLateMs: v.length ? r1(Math.max(...v)) : null, meanLateMs: v.length ? r1(mean(v)) : null };
}

/** Delivery of the offered rate: achieved start rate, dropped and late ticks. Pure; tested. */
export function deliveredRate(started, windowSec) { return windowSec > 0 ? r2(started / windowSec) : null; }

/** What a unit's guard looks at. Pure; tested. */
export function guardReason({ load1, retainedBytes }, { loadAbort = LOAD_ABORT, walLimit = SAFE_WAL_BYTES } = {}) {
  if (Number.isFinite(load1) && load1 > loadAbort) return `host load ${r1(load1)} above ${loadAbort}`;
  if (Number.isFinite(retainedBytes) && retainedBytes > walLimit) return `retained WAL ${Math.round(retainedBytes / MIB)} MiB above ${Math.round(walLimit / MIB)} MiB`;
  return null;
}

/** Per-registration end-to-end intervals (ms) from the outbox row's created_at to the inbox row's received / processed time. Pure; tested. */
export function e2eIntervals(outbox, inbox) {
  const toReceived = [], toProcessed = [], transport = []; let missing = 0;
  for (const [id, createdMs] of outbox) {
    const row = inbox.get(id);
    if (!row || row.processedAtMs === null || createdMs === null) { missing++; continue; }
    toReceived.push(row.receivedAtMs - createdMs); toProcessed.push(row.processedAtMs - createdMs); transport.push(row.processedAtMs - row.receivedAtMs);
  }
  return { toReceived, toProcessed, handling: transport, missing };
}

async function waitCalm(ctx, limit = LOAD_CALM, maxMs = 120_000) {
  const t0 = Date.now(); let load = os.loadavg()[0];
  while (load >= limit && Date.now() - t0 < maxMs && !ctx.stopped) { await sleep(10_000, ctx.signal); load = os.loadavg()[0]; }
  return r2(load);
}

export const E16 = {
  ...common, id: "E16", key: "sustained-throughput", title: "Sustained throughput", dashboard: "kafka", needs: ["kafka", "connect", "notif", "replicas2", "cdc"], streaming: ["cache-cdc", "outbox-cdc", "notif-consumer"], maxRunningMs: 3_600_000,
  pipelines: ["cdc-cache", "domain-outbox"], highlight: ["redis", "postgres", "wal", "debezium", "kafka", "consumer", "inbox", "caffeine"],
  summary: "Controlled, bounded registration and metadata-update workloads at fixed rates (open loop) for 30 to 60 seconds each, repeated in trials. Per rate: produced against consumed rate, consumer and connector lag, end-to-end latency percentiles, database load, dropped iterations and errors. The verdict rests on invariants (no loss, backlog drained, no duplicate effect, lag back to about zero); the throughput numbers are measurements.",
  architecture: "Two workloads, each run at the same list of rates. Registration: V real join requests through the edge at a fixed rate (open loop: a tick that finds too many requests in flight is a dropped iteration), fulfilled by the Redis Streams consumer, one outbox row per confirmation, Debezium outbox connector, Kafka events.Registration, notification-service inbox and effects; the end-to-end interval of every registration is the database timestamps outbox created_at to inbox processed_at. Metadata: lab touch updates of synthetic events at the same rates through both replicas, Debezium cache connector, Kafka otc.public.group_events, the cache-invalidation consumer, Redis fence; per update the commit-to-Kafka interval comes from the record (Kafka timestamp minus source.ts_ms), and a probe update every three seconds measures commit-to-fence-and-L1 the way E01 does. A guard watches the host load (abort above 14) and the retained WAL (abort above 256 MiB). After every unit the experiment waits for the pipeline to drain and checks the sets of ids stage by stage.",
  concepts: ["open-loop load", "produced versus consumed rate", "consumer lag", "replication slot lag", "end-to-end latency percentiles", "backlog drained"],
  params: [sel("workload", "Workload", "both", ["both", "registration", "metadata"]), sel("rates", "Rates (events per second)", "5,10,20", ["5,10,20", "5", "10", "20", "30,40", "5,10,20,40"]), num("durationSec", "Duration of each unit", 30, 30, 60, { unit: "s", presets: [30, 45, 60] }), num("trials", "Trials", 2, 1, 3, { unit: "trials" }), num("users", "Distinct users per cycle (registration)", 100, 50, 200, { unit: "users" }), num("pool", "Synthetic events updated in turn (metadata)", 16, 4, 40, { unit: "events" })],
  presetSets: [{ label: "5, 10, 20 per second, 2 trials", params: { workload: "both", rates: "5,10,20", durationSec: 30, trials: 2, users: 100, pool: 16 } }, { label: "smoke: 5 per second, 30 s", params: { workload: "both", rates: "5", durationSec: 30, trials: 1, users: 100, pool: 8 } }, { label: "up to 40 per second (guarded)", params: { workload: "both", rates: "5,10,20,40", durationSec: 30, trials: 1, users: 100, pool: 16 } }],
  invariants: meta([
    ["BACKLOG_DRAINED_NO_LOSS", "Every produced event reached every stage after the load ended", "registration: accepted = confirmed = outbox rows = inbox rows; metadata: every revision in Kafka, fence = database revision"],
    ["NO_DUPLICATE_EFFECT", "No duplicate effect", "intents = distinct intents = confirmations; no duplicate active registration"],
    ["LAG_RETURNED", "Consumer lag and connector lag returned to about zero", "both groups at lag 0, slot lag below 1 MiB, within the drain bound"],
    ["OFFERED_LOAD_DELIVERED", "The offered rate was delivered", "0 dropped iterations, at most 2 % late starts, 0 errors"],
    ["SAFETY_LIMITS_RESPECTED", "The guard never fired", "host load <= 14, retained WAL <= 256 MiB"],
    ["FENCE_MONOTONIC", "The Redis fence ended at the database revision", "fence = revision for every updated event"],
  ]),
  sourceFiles: [FILES.recorder, FILES.cdcConsumer, FILES.connectors, FILES.outboxConnector, FILES.notifListener, FILES.labController],
  tests: [TESTS.cdc, TESTS.events, TESTS.notif],
  limitations: [...EVENT_LIMITATIONS,
    "Rates are deliberately modest and bounded (5 to 40 per second); this characterises one laptop, not capacity. No saturation point is claimed: the guard stops a unit when the host load exceeds 14 or the retained WAL exceeds 256 MiB.",
    "The open-loop generator runs in the lab's Node process on the same machine, so its own scheduling delay is measured and reported (late starts) rather than hidden.",
    "End-to-end registration latency is database-clock to database-clock (outbox created_at is the transaction's start time, a slight underestimate of the commit; inbox processed_at is the notification-service transaction's time); both databases live in one PostgreSQL server, so no clock offset applies.",
    "Metadata commit-to-Kafka is the record timestamp (Kafka Connect's create time) minus Debezium's source.ts_ms; commit-to-fence under load is sampled by probes every three seconds (about 10 per unit), not measured for every update; the consumers' own mean (otc.cdc.latency.commit_to_fence) is reported as a mean only.",
    "Consumer lag is sampled from Prometheus every two seconds (scrape interval 5 s) and confirmed with the Kafka CLI after the unit; the peak is therefore a lower bound.",
    "Docker Desktop shares the laptop's CPU with other work; a trial that ran while the host load was above 8 is flagged.",
  ],
  async prepare(ctx) {
    const x = ctx.ed.e16 = { units: [], hostStats: makeHostStats(ctx.cfg), metaPool: [], probeEv: null };
    const rates = ratesOf(ctx.params.rates);
    x.plan = [];
    for (let t = 1; t <= ctx.params.trials; t++) for (const rate of rates) for (const w of ["registration", "metadata"]) if (ctx.params.workload === "both" || ctx.params.workload === w) x.plan.push({ workload: w, rate, trial: t });
    if (ctx.params.workload !== "registration") {
      for (let i = 0; i < ctx.params.pool; i++) x.metaPool.push(await ctx.edEvent(`E16 meta ${i + 1}`, 50));
      x.probeEv = await ctx.edEvent("E16 probe", 50);
    }
    if (ctx.params.workload !== "metadata") await ctx.provisionUsers(ctx.params.users);
    ctx.tl(`plan: ${x.plan.map((u) => `${u.workload}@${u.rate}#${u.trial}`).join(", ")}`);
  },
  async warmup(ctx) { const x = ctx.ed.e16; if (ctx.params.workload !== "registration") for (const ev of [...x.metaPool, x.probeEv]) for (const r of ctx.cl.active()) await ctx.cl.read(r, ev.id); await ctx.client.warm(8); },
  async run(ctx) {
    const x = ctx.ed.e16;
    for (let i = 0; i < x.plan.length && !ctx.stopped; i++) {
      const u = { ...x.plan[i], index: i + 1 };
      ctx.progress("RUNNING", i, x.plan.length, `Unit ${i + 1}/${x.plan.length}: ${u.workload} at ${u.rate}/s (trial ${u.trial})`);
      u.loadAtStart = await waitCalm(ctx);
      if (u.loadAtStart >= LOAD_ABORT) u.loadAtStart = await waitCalm(ctx, LOAD_ABORT, 300_000);   // the safety limit gets a longer wait before a unit is skipped
      if (u.loadAtStart >= LOAD_ABORT) { u.skipped = `host load ${u.loadAtStart} stayed above ${LOAD_ABORT}`; ctx.gap(`unit ${i + 1} (${u.workload}@${u.rate}) skipped: ${u.skipped}`); x.units.push(u); continue; }
      if (u.loadAtStart >= LOAD_CALM) ctx.gap(`unit ${i + 1} (${u.workload}@${u.rate}, trial ${u.trial}) started with the host load at ${u.loadAtStart} (calm limit ${LOAD_CALM})`);
      x.units.push(u);
      try { await (u.workload === "registration" ? registrationUnit(ctx, x, u) : metadataUnit(ctx, x, u)); }
      catch (err) { u.error = String(err.message).slice(0, 200); ctx.gap(`unit ${i + 1} (${u.workload}@${u.rate}) ended with an error: ${u.error}`); if (err.name === "Blocked") throw err; }
      ctx.tl(`unit ${u.index} ${u.workload}@${u.rate} #${u.trial}: ${u.summary ?? u.error ?? u.aborted ?? "no summary"}`);
      if (u.aborted) break;
    }
  },
  async invariantsFor(ctx) { return invariantsE16(ctx); },
};

// ------------------------------------------------------------------------------------------ common unit pieces

async function snapshotPre(ctx, u, { needOffsets = false } = {}) {
  const { kafka, pgx, notif } = ctx.ed;
  u.pre = { at: Date.now(), regEndSum: await topicEndProm(ctx, REG_TOPIC), cdcEndSum: await topicEndProm(ctx, CDC_TOPIC), regEnd: null, cdcEnd: null };
  if (needOffsets) { try { u.pre.cdcEnd = await kafka.endOffsets(CDC_TOPIC); } catch (err) { u.kafkaEvidenceGap = `end offsets of ${CDC_TOPIC} could not be read before the unit: ${String(err.message).slice(0, 100)}`; ctx.gap(`unit ${u.index}: ${u.kafkaEvidenceGap}`); } }
  u.pre.slotCache = await pgx.slot("dbz_cache_slot").catch(() => null); u.pre.slotOutbox = await pgx.slot("dbz_outbox_slot").catch(() => null);
  u.pre.wal = await pgx.walStat().catch(() => null); u.pre.db = await pgx.dbStats().catch(() => null);
  u.pre.cdc = Object.fromEntries(await Promise.all(ctx.cl.active().map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
  u.pre.prom = Object.fromEntries(await Promise.all(ctx.cl.active().map(async (r) => [r.name, await promDigest(r)])));
  u.pre.notif = await notif.metrics().catch(() => null);
}

/** Samples lag, slot state and host load every ~2 s until stopped; sets u.aborted when the guard fires. Returns { stop }. */
function startSampler(ctx, x, u) {
  const { pgx, prom } = ctx.ed;
  u.series = { consumerLagCache: [], consumerLagNotif: [], slotLagCache: [], slotLagOutbox: [], retainedCache: [], retainedOutbox: [], load1: [] };
  u.host = []; let running = true, hostBusy = false, lastHost = 0;
  const loop = (async () => {
    while (running) {
      const t = Date.now();
      try {
        const [lc, ln, sc, so] = await Promise.all([prom.instant("groupLagSum", "cache-invalidation"), prom.instant("groupLagSum", "notification-service"), pgx.slot("dbz_cache_slot", 20_000).catch(() => null), pgx.slot("dbz_outbox_slot", 20_000).catch(() => null)]);
        const at = iso(t), load1 = os.loadavg()[0];
        const cl = prom.scalar(lc), nl = prom.scalar(ln);
        if (cl !== null) u.series.consumerLagCache.push([at, cl]); if (nl !== null) u.series.consumerLagNotif.push([at, nl]);
        if (sc) { u.series.slotLagCache.push([at, sc.lagBytes]); u.series.retainedCache.push([at, sc.retainedBytes]); }
        if (so) { u.series.slotLagOutbox.push([at, so.lagBytes]); u.series.retainedOutbox.push([at, so.retainedBytes]); }
        u.series.load1.push([at, r2(load1)]);
        const why = guardReason({ load1, retainedBytes: Math.max(sc?.retainedBytes ?? 0, so?.retainedBytes ?? 0) });
        if (why && !u.aborted) { u.aborted = why; ctx.gap(`unit ${u.index} (${u.workload}@${u.rate}): guard fired, the load generator stops: ${why}`); }
        if (!hostBusy && Date.now() - lastHost > 20_000) { hostBusy = true; lastHost = Date.now(); x.hostStats.sample().then((s) => { if (s) u.host.push(s); }).finally(() => { hostBusy = false; }); }
      } catch { /* sampling is best effort; a gap in a series is visible */ }
      await sleep(Math.max(200, 2000 - (Date.now() - t)), ctx.signal).catch(() => {});
    }
  })();
  return { stop: async () => { running = false; await loop; } };
}

/** The open-loop generator: `total` ticks at `rate` per second; op(k) runs concurrently. Returns { lateness, dropped, startedMs, endedMs }. */
async function openLoop(ctx, u, total, rate, op) {
  const interval = 1000 / rate, cap = Math.max(40, rate * 4);
  const inflight = new Set(), lateness = []; let dropped = 0;
  const t0 = performance.now(); const wall0 = Date.now();
  for (let k = 0; k < total && !ctx.stopped && !u.aborted; k++) {
    const due = t0 + k * interval;
    let now = performance.now();
    if (due > now) { await sleep(Math.max(0, due - now), ctx.signal).catch(() => {}); now = performance.now(); }
    lateness.push(Math.max(0, now - due));
    if (inflight.size >= cap) { dropped++; continue; }
    const pr = op(k).catch((err) => { u.opErrors = (u.opErrors ?? 0) + 1; u.lastOpError = String(err?.message ?? err).slice(0, 100); }).finally(() => inflight.delete(pr));
    inflight.add(pr);
  }
  const wall1 = Date.now();
  await Promise.all([...inflight]);
  return { lateness, dropped, startedMs: wall0, endedMs: wall1, finishedMs: Date.now(), windowSec: (wall1 - wall0) / 1000 };
}

/** Consumer lag of a group on a topic: the Kafka CLI when it answers, else the Prometheus exporter (labelled). Null when neither. */
async function lagNow(ctx, group, topic) {
  try { const d = await ctx.ed.kafka.describeGroup(group); return { ...groupLag(d.rows, topic), source: "kafka-consumer-groups" }; } catch { /* the CLI JVM did not start in time on a loaded host */ }
  const v = ctx.ed.prom.scalar(await ctx.ed.prom.instant("groupLagSum", group));
  return v === null ? null : { total: v, partitions: null, members: null, source: "prometheus kafka_consumergroup_lag_sum" };
}

/** Sum of the end offsets of a topic from the Kafka exporter (Prometheus), null when unreadable. */
async function topicEndProm(ctx, topic) { return ctx.ed.prom.scalar(await ctx.ed.prom.instant("topicEnd", topic)); }

/** Waits until both consumer groups are at lag 0 and both slots are released (below 1 MiB); records what it saw. */
async function waitLagsZero(ctx, u, timeoutMs = 120_000) {
  const t0 = Date.now();
  // A slot only advances past WAL its own publication carries (or a heartbeat), so the outbox slot's byte lag drifts upward with the
  // instance's other WAL and is a lag of THIS unit only for the registration workload (see the notes of E16).
  const outboxRelevant = u.workload === "registration";
  const r = await until(async () => {
    const [a, b, sc, so] = await Promise.all([lagNow(ctx, "cache-invalidation", CDC_TOPIC), lagNow(ctx, "notification-service", REG_TOPIC), ctx.ed.pgx.slot("dbz_cache_slot").catch(() => null), ctx.ed.pgx.slot("dbz_outbox_slot").catch(() => null)]);
    u.final = { lagCache: a?.total ?? null, lagNotif: b?.total ?? null, lagSource: a?.source ?? null, slotLagCache: sc?.lagBytes ?? null, slotLagOutbox: so?.lagBytes ?? null, outboxSlotRelevant: outboxRelevant, slotsActive: sc?.active === true && so?.active === true, retained: Math.max(sc?.retainedBytes ?? 0, so?.retainedBytes ?? 0) };
    const lagsOk = a && b && a.total === 0 && b.total === 0;
    const slotsOk = sc && so && sc.lagBytes < MIB && (!outboxRelevant || so.lagBytes < MIB);
    return lagsOk && slotsOk ? true : null;
  }, { timeoutMs, everyMs: 3000, signal: ctx.signal });
  u.lagsZeroMs = r ? Date.now() - t0 : null;
  return Boolean(r);
}

const peak = (series) => { const v = series.map((p) => p[1]).filter((n) => Number.isFinite(n)); return v.length ? Math.max(...v) : null; };

function dbLoad(u, post) {
  const secs = (post.db.dbClockMs - u.pre.db.dbClockMs) / 1000;
  const per = (a, b) => (a !== null && b !== null && secs > 0 ? r1((b - a) / secs) : null);
  return { windowSec: r1(secs), commitsPerSec: per(u.pre.db.xactCommit, post.db.xactCommit), tuplesInsertedPerSec: per(u.pre.db.tupInserted, post.db.tupInserted), tuplesUpdatedPerSec: per(u.pre.db.tupUpdated, post.db.tupUpdated), walBytesPerSec: per(u.pre.wal.lsnBytes, post.wal.lsnBytes), walRecordsPerSec: per(u.pre.wal.records, post.wal.records), walFpiPerSec: per(u.pre.wal.fpi, post.wal.fpi) };
}

// ------------------------------------------------------------------------------------------ registration unit

async function registrationUnit(ctx, x, u) {
  const { pgx, kafka, notif } = ctx.ed, p = ctx.params, U = p.users;
  const total = u.rate * p.durationSec, nEvents = Math.ceil(total / U);
  const evs = [];
  for (let i = 0; i < nEvents; i++) evs.push(await ctx.edEvent(`E16 reg r${u.rate} t${u.trial} #${i + 1}`, U + 20));
  const parts = await fetchParticipantsRetry(ctx, U);
  await ctx.client.warm(Math.min(64, u.rate * 3));
  u.expected = total; u.events = evs.map((e) => e.id);
  await sleep(2000, ctx.signal);
  await snapshotPre(ctx, u);
  const joins0 = ctx.joins.length; u.t0 = Date.now();
  const sampler = startSampler(ctx, x, u);
  const gen = await openLoop(ctx, u, total, u.rate, async (k) => { await ctx.join(parts[k % U], evs[Math.floor(k / U)], { track: false }); });
  await ctx.resolveUncertain();
  u.gen = { ...scheduleSummary(gen.lateness, gen.dropped, 1000 / u.rate), windowSec: r1(gen.windowSec), deliveredPerSec: deliveredRate(gen.lateness.length, gen.windowSec) };
  const mine = ctx.joins.slice(joins0);
  const accepted = sum(evs.map((e) => ctx.acceptedSet(e).size));
  const errs = {}; for (const j of mine) if (j.kind !== "accepted") { const k = `${j.kind}:${j.status}${j.code ? "/" + j.code : ""}`; errs[k] = (errs[k] ?? 0) + 1; }
  u.http = { requests: mine.length, accepted, errors: errs, errorCount: mine.filter((j) => j.kind !== "accepted").length, join: lat(mine.filter((j) => j.kind === "accepted").map((j) => j.ms)) };
  // ---- drain
  const ids = u.events, drainStart = Date.now();
  const conf = await until(async () => { const c = await pgx.regCountsMany(ids); return c.confirmed >= accepted && c.transient === 0 ? c : null; }, { timeoutMs: 120_000, everyMs: 1000, signal: ctx.signal });
  u.confirmedMs = conf ? Date.now() - gen.endedMs : null;
  const regs = await pgx.regCountsMany(ids);
  let outbox = await pgx.outboxByGroupEvents(ids);
  const inboxDone = await until(async () => { outbox = await pgx.outboxByGroupEvents(ids); const r = await pgx.inboxCount([...outbox.keys()]); return outbox.size >= regs.confirmed && r.distinct >= outbox.size ? r : null; }, { timeoutMs: 240_000, everyMs: 2000, signal: ctx.signal });
  u.drainSec = inboxDone ? r1((Date.now() - gen.endedMs) / 1000) : null;
  u.inboxCompleteWithinBound = Boolean(inboxDone);
  u.tDrained = Date.now();
  const post = { db: await pgx.dbStats(), wal: await pgx.walStat() };
  const lagOk = await waitLagsZero(ctx, u, 120_000);
  await sampler.stop();
  // ---- evidence
  const outIds = [...outbox.keys()];
  const inboxRows = await pgx.inboxRows(outIds);
  const eff = await pgx.effectsCount(outIds);
  // physical record counts from the Kafka exporter, once it has caught up with the records this unit must have produced
  await until(async () => { const r = await topicEndProm(ctx, REG_TOPIC), c = await topicEndProm(ctx, CDC_TOPIC); return r !== null && c !== null && u.pre.regEndSum !== null && u.pre.cdcEndSum !== null && r - u.pre.regEndSum >= outbox.size && c - u.pre.cdcEndSum >= accepted ? { r, c } : null; }, { timeoutMs: 45_000, everyMs: 3000, signal: ctx.signal });
  post.regEndSum = await topicEndProm(ctx, REG_TOPIC); post.cdcEndSum = await topicEndProm(ctx, CDC_TOPIC);
  const e2e = e2eIntervals(outbox, inboxRows);
  const created = [...outbox.values()].filter((v) => v !== null), processed = [...inboxRows.values()].map((r) => r.processedAtMs).filter((v) => v !== null);
  const busySec = created.length && processed.length ? (Math.max(...processed) - Math.min(...created)) / 1000 : null;
  const physical = post.regEndSum !== null && u.pre.regEndSum !== null ? post.regEndSum - u.pre.regEndSum : null;
  const cdcRecs = post.cdcEndSum !== null && u.pre.cdcEndSum !== null ? post.cdcEndSum - u.pre.cdcEndSum : null;
  const cdcAfter = Object.fromEntries(await Promise.all(ctx.cl.active().map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
  const dc = (k) => sum(ctx.cl.active().map((r) => (cdcAfter[r.name]?.counters?.[k] ?? 0) - (u.pre.cdc[r.name]?.counters?.[k] ?? 0)));
  Object.assign(u, {
    accepted, confirmed: regs.confirmed, duplicateActive: regs.duplicateActive, outboxRows: outbox.size, inboxRows: inboxRows.size, physicalRegistrationRecords: physical, intents: eff.intents, distinctIntents: eff.distinctIntents, projections: eff.projections,
    cdcRecords: cdcRecs, cdcIrrelevant: dc("irrelevant"), cdcApplied: dc("applied"),
    rates: { offeredPerSec: u.rate, producedPerSec: r2(accepted / u.gen.windowSec), confirmedPerSec: r2(regs.confirmed / u.gen.windowSec), consumedPerSecOverBusyPeriod: busySec ? r2(inboxRows.size / busySec) : null, busyPeriodSec: r1(busySec) },
    e2e: { outboxToReceivedMs: lat(e2e.toReceived), outboxToProcessedMs: lat(e2e.toProcessed), handlingMs: lat(e2e.handling), missing: e2e.missing },
    db: dbLoad(u, post), peaks: { consumerLagNotif: peak(u.series.consumerLagNotif), consumerLagCache: peak(u.series.consumerLagCache), slotLagOutboxBytes: peak(u.series.slotLagOutbox), slotLagCacheBytes: peak(u.series.slotLagCache), retainedWalBytes: Math.max(peak(u.series.retainedOutbox) ?? 0, peak(u.series.retainedCache) ?? 0), load1: peak(u.series.load1) },
    containers: summariseStats(u.host.filter((h) => h.at >= u.t0 && h.at <= u.tDrained)), lagReturned: lagOk, loadAtEnd: r2(os.loadavg()[0]),
  });
  u.summary = `accepted ${accepted}/${total} (${u.rates.producedPerSec}/s), confirmed ${regs.confirmed}, outbox ${outbox.size}, inbox ${inboxRows.size}, e2e p50 ${u.e2e.outboxToProcessedMs?.p50 ?? "n/a"} ms p95 ${u.e2e.outboxToProcessedMs?.p95 ?? "n/a"} ms, drained ${u.drainSec ?? "NOT"} s, dropped ${u.gen.dropped}, errors ${u.http.errorCount}`;
  u.ok = {
    noLoss: Boolean(conf) && regs.confirmed === accepted && outbox.size === regs.confirmed && inboxRows.size === outbox.size && e2e.missing === 0 && physical !== null && physical >= outbox.size,
    noDuplicateEffect: eff.intents === outbox.size && eff.distinctIntents === outbox.size && eff.projections === regs.confirmed && regs.duplicateActive === 0,
    lagReturned: lagOk && u.final?.slotsActive === true, delivered: u.gen.dropped === 0 && u.gen.lateStarts <= Math.ceil(0.02 * total) && u.http.errorCount === 0 && !u.opErrors,
    safe: !u.aborted,
  };
}

// ------------------------------------------------------------------------------------------ metadata unit

async function metadataUnit(ctx, x, u) {
  const { pgx, kafka } = ctx.ed, p = ctx.params, pool = x.metaPool, reps = ctx.cl.active();
  const total = u.rate * p.durationSec;
  u.expected = total;
  const allEv = [...pool, x.probeEv], ids = allEv.map((e) => e.id);
  const rev0 = await pgx.groupEventsMany(ids);
  for (const ev of allEv) for (const r of reps) await ctx.cl.read(r, ev.id);
  await sleep(2000, ctx.signal);
  await snapshotPre(ctx, u, { needOffsets: true });
  u.t0 = Date.now();
  const sampler = startSampler(ctx, x, u);
  const ok = [], bad = []; const perEvent = new Map(ids.map((i) => [i, 0]));
  let probing = true; const probes = [];
  const probeLoop = (async () => {
    await sleep(2500, ctx.signal).catch(() => {});
    for (let i = 0; probing && !ctx.stopped && !u.aborted; i++) {
      const warm = await Promise.all(reps.map((r) => ctx.cl.read(r, x.probeEv.id)));
      const t = await touch(ctx, reps[i % 2], x.probeEv.id);
      if (t.ok) {
        perEvent.set(x.probeEv.id, perEvent.get(x.probeEv.id) + 1);
        const conv = await observeConvergence(ctx, x.probeEv.id, t.revision, { timeoutMs: 20_000, everyMs: 25 });
        const fence = conv.fenceAt !== null ? conv.fenceAt - t.statementClockMs : null;
        const all = conv.converged ? Math.max(conv.fenceAt, ...Object.values(conv.l1At)) - t.statementClockMs : null;
        probes.push({ fenceMs: fence, bothMs: all, converged: conv.converged, warm: warm.every((w) => w.status === 200) });
      }
      await sleep(3000, ctx.signal).catch(() => {});
    }
  })();
  const gen = await openLoop(ctx, u, total, u.rate, async (k) => {
    const ev = pool[k % pool.length]; const t0 = performance.now();
    const t = await touch(ctx, reps[k % 2], ev.id);
    const ms = performance.now() - t0;
    if (t.ok) { ok.push({ id: ev.id, revision: t.revision, commitMs: t.statementClockMs, httpMs: ms }); perEvent.set(ev.id, perEvent.get(ev.id) + 1); } else bad.push({ status: t.status, ms });
  });
  probing = false; await probeLoop;
  u.gen = { ...scheduleSummary(gen.lateness, gen.dropped, 1000 / u.rate), windowSec: r1(gen.windowSec), deliveredPerSec: deliveredRate(gen.lateness.length, gen.windowSec) };
  const errs = {}; for (const b of bad) { const k = `HTTP ${b.status}`; errs[k] = (errs[k] ?? 0) + 1; }
  u.http = { requests: ok.length + bad.length, accepted: ok.length, errors: errs, errorCount: bad.length, touch: lat(ok.map((o) => o.httpMs)) };
  // ---- drain: the fence of every event reaches its database revision
  const want = new Map(ids.map((i) => [i, (rev0.get(i)?.revision ?? 1) + perEvent.get(i)]));
  let finalDb = new Map(), fences = new Map();
  const drained = await until(async () => {
    finalDb = await pgx.groupEventsMany(ids);
    const sts = await Promise.all(ids.map((id) => ctx.cl.state(reps[0], id)));
    ids.forEach((id, i) => fences.set(id, sts[i]?.l2?.fence ?? null));
    return ids.every((id) => finalDb.get(id)?.revision === want.get(id) && (fences.get(id) ?? 0) >= want.get(id)) ? true : null;
  }, { timeoutMs: 90_000, everyMs: 1500, signal: ctx.signal });
  u.drainSec = drained ? r1((Date.now() - gen.endedMs) / 1000) : null;
  u.tDrained = Date.now();
  const post = { db: await pgx.dbStats(), wal: await pgx.walStat(), cdcEnd: null };
  const lagOk = await waitLagsZero(ctx, u, 120_000);
  await sampler.stop();
  // ---- Kafka evidence (the CLI can fail on a loaded host: then the record-level evidence is a gap, never a guess)
  let recs = [];
  if (u.pre.cdcEnd) { try { post.cdcEnd = await kafka.endOffsets(CDC_TOPIC); recs = (await kafka.readRange(CDC_TOPIC, u.pre.cdcEnd, post.cdcEnd, { timeoutMs: 20_000 })).filter((r) => r.json).map((r) => ({ r, e: envelope(r) })).filter(({ e }) => e?.after?.id && ids.includes(e.after.id)); } catch (err) { u.kafkaEvidenceGap = `the change records could not be read after the unit: ${String(err.message).slice(0, 100)}`; ctx.gap(`unit ${u.index}: ${u.kafkaEvidenceGap}`); } }
  const kafkaOk = Boolean(u.pre.cdcEnd && post.cdcEnd);
  const byEv = new Map(ids.map((i) => [i, new Set()]));
  const c2k = [];
  for (const { r, e } of recs) { byEv.get(e.after.id)?.add(e.after.revision); if (e.source?.ts_ms && r.timestamp) c2k.push(r.timestamp - e.source.ts_ms); }
  const missingRev = []; if (kafkaOk) for (const id of ids) for (let rv = (rev0.get(id)?.revision ?? 1) + 1; rv <= want.get(id); rv++) if (!byEv.get(id).has(rv)) missingRev.push(`${id.slice(0, 8)}@${rv}`);
  const cdcAfter = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
  const promAfter = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await promDigest(r)])));
  const dc = (k) => sum(reps.map((r) => (cdcAfter[r.name]?.counters?.[k] ?? 0) - (u.pre.cdc[r.name]?.counters?.[k] ?? 0)));
  let tN = 0, tS = 0; for (const r of reps) { const a = u.pre.prom[r.name]?.commitToFence, b = promAfter[r.name]?.commitToFence; if (a && b && a.count !== null && b.count !== null) { tN += b.count - a.count; tS += b.sumSec - a.sumSec; } }
  const updates = ok.length + probes.length;
  Object.assign(u, {
    accepted: ok.length, probesRun: probes.length, updates, kafkaOk, cdcRecords: kafkaOk ? Object.keys(post.cdcEnd).reduce((a, pa) => a + (post.cdcEnd[pa] - (u.pre.cdcEnd[pa] ?? 0)), 0) : null, cdcRecordsForPool: kafkaOk ? recs.length : null, missingRevisions: kafkaOk ? missingRev : null,
    cdcApplied: dc("applied"), cdcNoop: dc("noop"), cdcIrrelevant: dc("irrelevant"), cdcInvalid: dc("invalid"), dlt: dc("deadLettered"),
    fenceEqualsRevision: ids.every((id) => finalDb.get(id)?.revision === want.get(id) && (fences.get(id) ?? 0) >= want.get(id)),
    rates: { offeredPerSec: u.rate, producedPerSec: r2(ok.length / u.gen.windowSec), appliedPerSec: r2(dc("applied") / u.gen.windowSec) },
    e2e: { commitToKafkaMs: lat(c2k), probeCommitToFenceMs: lat(probes.filter((q) => q.converged).map((q) => q.fenceMs)), probeCommitToFenceAndL1Ms: lat(probes.filter((q) => q.converged).map((q) => q.bothMs)), probesUnconverged: probes.filter((q) => !q.converged).length, consumerMeanCommitToFenceMs: tN > 0 ? r1((tS / tN) * 1000) : null, consumerTimerSamples: tN },
    db: dbLoad(u, post), peaks: { consumerLagCache: peak(u.series.consumerLagCache), slotLagCacheBytes: peak(u.series.slotLagCache), retainedWalBytes: peak(u.series.retainedCache), load1: peak(u.series.load1) },
    containers: summariseStats(u.host.filter((h) => h.at >= u.t0 && h.at <= u.tDrained)), lagReturned: lagOk, loadAtEnd: r2(os.loadavg()[0]),
  });
  u.summary = `updates ${updates} (${u.rates.producedPerSec}/s), CDC records ${kafkaOk ? recs.length : "not read"}, applied ${u.cdcApplied}, commit-to-Kafka p50 ${u.e2e.commitToKafkaMs?.p50 ?? "n/a"} ms p95 ${u.e2e.commitToKafkaMs?.p95 ?? "n/a"} ms, probe fence p50 ${u.e2e.probeCommitToFenceMs?.p50 ?? "n/a"} ms, drained ${u.drainSec ?? "NOT"} s, missing revisions ${kafkaOk ? missingRev.length : "n/a"}, dropped ${u.gen.dropped}, errors ${u.http.errorCount}`;
  u.ok = {
    noLoss: Boolean(drained) && kafkaOk && missingRev.length === 0 && recs.length >= updates && u.cdcApplied + u.cdcNoop >= updates,
    noDuplicateEffect: u.cdcInvalid === 0 && u.dlt === 0,
    lagReturned: lagOk && u.final?.slotsActive === true, delivered: u.gen.dropped === 0 && u.gen.lateStarts <= Math.ceil(0.02 * total) && u.http.errorCount === 0 && !u.opErrors,
    safe: !u.aborted, fence: u.fenceEqualsRevision,
  };
}

// ------------------------------------------------------------------------------------------ verdict

function invariantsE16(ctx) {
  const x = ctx.ed.e16, rec = ctx.ed.rec, ran = x.units.filter((u) => u.ok), skipped = x.units.filter((u) => u.skipped);
  const all = (key) => ran.length > 0 && ran.every((u) => u.ok[key]);
  const anyRun = ran.length === x.plan.length;
  const kafkaGap = ran.some((u) => u.kafkaEvidenceGap);
  const label = (u) => `${u.workload}@${u.rate}#${u.trial}`;
  // Aggregate per workload and rate across trials.
  const groups = new Map();
  for (const u of ran) { const k = `${u.workload}@${u.rate}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(u); }
  const rng = (vals) => { const v = vals.filter((n) => Number.isFinite(n)); return v.length ? { min: r2(Math.min(...v)), max: r2(Math.max(...v)), median: r2(median(v)), trials: v.length } : null; };
  const variants = [...groups.entries()].map(([k, us]) => ({ name: k, unsafeBaseline: false, metrics: flattenMetrics(us[0].workload === "registration" ? {
    trials: us.length, offeredPerSec: us[0].rate, producedPerSec: rng(us.map((u) => u.rates.producedPerSec)), confirmedPerSec: rng(us.map((u) => u.rates.confirmedPerSec)), consumedPerSecOverBusyPeriod: rng(us.map((u) => u.rates.consumedPerSecOverBusyPeriod)),
    e2eOutboxToProcessedP50Ms: rng(us.map((u) => u.e2e.outboxToProcessedMs?.p50)), e2eP95Ms: rng(us.map((u) => u.e2e.outboxToProcessedMs?.p95)), e2eP99Ms: rng(us.map((u) => u.e2e.outboxToProcessedMs?.p99)), e2eMaxMs: rng(us.map((u) => u.e2e.outboxToProcessedMs?.max)),
    joinP95Ms: rng(us.map((u) => u.http.join?.p95)), peakConsumerLagNotification: rng(us.map((u) => u.peaks.consumerLagNotif)), peakSlotLagOutboxKiB: rng(us.map((u) => (u.peaks.slotLagOutboxBytes ?? NaN) / 1024)), drainSec: rng(us.map((u) => u.drainSec)),
    dbCommitsPerSec: rng(us.map((u) => u.db.commitsPerSec)), walKiBPerSec: rng(us.map((u) => (u.db.walBytesPerSec ?? NaN) / 1024)), dropped: us.map((u) => u.gen.dropped), lateStarts: us.map((u) => u.gen.lateStarts), errors: us.map((u) => u.http.errorCount), hostLoadAtStart: us.map((u) => u.loadAtStart),
  } : {
    trials: us.length, offeredPerSec: us[0].rate, producedPerSec: rng(us.map((u) => u.rates.producedPerSec)), cdcAppliedPerSec: rng(us.map((u) => u.rates.appliedPerSec)),
    commitToKafkaP50Ms: rng(us.map((u) => u.e2e.commitToKafkaMs?.p50)), commitToKafkaP95Ms: rng(us.map((u) => u.e2e.commitToKafkaMs?.p95)), commitToKafkaP99Ms: rng(us.map((u) => u.e2e.commitToKafkaMs?.p99)), commitToKafkaMaxMs: rng(us.map((u) => u.e2e.commitToKafkaMs?.max)),
    probeCommitToFenceP50Ms: rng(us.map((u) => u.e2e.probeCommitToFenceMs?.p50)), probeCommitToFenceAndL1P50Ms: rng(us.map((u) => u.e2e.probeCommitToFenceAndL1Ms?.p50)), consumerMeanCommitToFenceMs: rng(us.map((u) => u.e2e.consumerMeanCommitToFenceMs)),
    peakConsumerLagCache: rng(us.map((u) => u.peaks.consumerLagCache)), peakSlotLagCacheKiB: rng(us.map((u) => (u.peaks.slotLagCacheBytes ?? NaN) / 1024)), drainSec: rng(us.map((u) => u.drainSec)),
    dbCommitsPerSec: rng(us.map((u) => u.db.commitsPerSec)), walKiBPerSec: rng(us.map((u) => (u.db.walBytesPerSec ?? NaN) / 1024)), dropped: us.map((u) => u.gen.dropped), lateStarts: us.map((u) => u.gen.lateStarts), errors: us.map((u) => u.http.errorCount), hostLoadAtStart: us.map((u) => u.loadAtStart),
  }) }));
  rec.comparison = { title: "Sustained throughput by workload and offered rate (range over trials)", variants, units: x.units.map((u) => ({ unit: label(u), index: u.index, loadAtStart: u.loadAtStart, loadAtEnd: u.loadAtEnd ?? null, skipped: u.skipped ?? null, aborted: u.aborted ?? null, error: u.error ?? null, summary: u.summary ?? null, gen: u.gen ?? null, rates: u.rates ?? null, e2e: u.e2e ?? null, http: u.http ?? null, final: u.final ?? null, peaks: u.peaks ?? null, db: u.db ?? null, containers: u.containers ?? null, counts: u.workload === "registration" ? { accepted: u.accepted, confirmed: u.confirmed, outbox: u.outboxRows, inbox: u.inboxRows, physicalKafkaRecords: u.physicalRegistrationRecords, intents: u.intents, distinctIntents: u.distinctIntents, projections: u.projections, cdcRecords: u.cdcRecords, cdcIrrelevant: u.cdcIrrelevant, cdcApplied: u.cdcApplied } : { accepted: u.accepted, probes: u.probesRun, cdcRecordsForPool: u.cdcRecordsForPool, missingRevisions: u.missingRevisions, cdcApplied: u.cdcApplied, cdcNoop: u.cdcNoop, cdcIrrelevant: u.cdcIrrelevant }, ok: u.ok ?? null })),
    verdictNote: "Throughput and latency figures are measurements of this machine under the stated load; the verdict rests on the invariants only." };
  const regs = ran.filter((u) => u.workload === "registration"), metas = ran.filter((u) => u.workload === "metadata");
  Object.assign(rec.kpis, {
    httpAccepted: sum(ran.map((u) => u.accepted ?? 0)), confirmedRegistrations: sum(regs.map((u) => u.confirmed ?? 0)), expectedLogicalEvents: sum(regs.map((u) => u.accepted ?? 0)), committedOutboxRows: sum(regs.map((u) => u.outboxRows ?? 0)), physicalKafkaRecords: sum(regs.map((u) => u.physicalRegistrationRecords ?? 0)),
    uniqueLogicalEvents: sum(regs.map((u) => u.outboxRows ?? 0)), inboxRows: sum(regs.map((u) => u.inboxRows ?? 0)), businessEffects: sum(regs.map((u) => u.intents ?? 0)), duplicateDeliveries: sum(regs.map((u) => Math.max(0, (u.physicalRegistrationRecords ?? 0) - (u.outboxRows ?? 0)))), missingEvents: sum(regs.map((u) => Math.max(0, (u.outboxRows ?? 0) - (u.inboxRows ?? 0)))) + sum(metas.map((u) => u.missingRevisions?.length ?? 0)),
    dltRecords: sum(metas.map((u) => u.dlt ?? 0)), peakConsumerLag: Math.max(0, ...ran.map((u) => Math.max(u.peaks?.consumerLagNotif ?? 0, u.peaks?.consumerLagCache ?? 0))), cdcCapturedEvents: sum(metas.map((u) => u.cdcRecordsForPool ?? 0)), fenceAdvancements: sum(metas.map((u) => u.cdcApplied ?? 0)),
  });
  rec.latencyMs.endToEnd = regs.length ? regs[regs.length - 1].e2e.outboxToProcessedMs : null;
  rec.latencyMs.commitToCdc = null; rec.latencyMs.commitToFence = metas.length ? metas[metas.length - 1].e2e.probeCommitToFenceMs : null;
  rec.latencyMs.semantics = "Per-unit figures are in comparison.units. endToEnd shows the LAST registration unit's outbox created_at -> inbox processed_at (database clocks of one PostgreSQL server); commitToFence shows the LAST metadata unit's probe updates (lab polling of the Redis fence, clock-offset corrected). Every unit's own percentiles, with n, are in the comparison table.";
  for (const u of ran) for (const [name, key] of [["consumerLagNotification", "consumerLagNotif"], ["consumerLagCacheInvalidation", "consumerLagCache"]]) if (u.series[key].length && (name === "consumerLagNotification") === (u.workload === "registration")) rec.series.push({ name: `${name}.${label(u)}`, unit: "records", points: u.series[key], source: "Prometheus kafka_consumergroup_lag_sum (sampled every 2 s)" });
  for (const u of ran) { const sk = u.workload === "registration" ? "slotLagOutbox" : "slotLagCache"; if (u.series[sk].length) rec.series.push({ name: `slotLagBytes.${label(u)}`, unit: "bytes", points: u.series[sk], source: "pg_replication_slots (read-only role)" }); }
  for (const u of x.units) rec.notes.push(`unit ${u.index} ${label(u)}: host load ${u.loadAtStart ?? "?"} at start, ${u.loadAtEnd ?? "?"} at end${u.skipped ? `; SKIPPED (${u.skipped})` : ""}${u.aborted ? `; ABORTED (${u.aborted})` : ""}${u.error ? `; ERROR (${u.error})` : ""}`);
  for (const u of ran) eov(ctx, `UNIT_${label(u)}`, `${u.expected} offered`, u.summary);
  ctx.ed.summary = `${ran.length}/${x.plan.length} units${skipped.length ? `, ${skipped.length} skipped` : ""}; ${ran.map((u) => `${label(u)}: ${u.workload === "registration" ? `${u.rates.producedPerSec}/s accepted, e2e p95 ${u.e2e.outboxToProcessedMs?.p95 ?? "n/a"} ms` : `${u.rates.producedPerSec}/s applied, commit-to-Kafka p95 ${u.e2e.commitToKafkaMs?.p95 ?? "n/a"} ms`}`).join("; ")}`;
  const gaps = (k) => ran.filter((u) => !u.ok[k]).map(label);
  const unitsNote = (k, f) => ran.map((u) => `${label(u)} ${f(u)}`).join("; ");
  return [
    I("BACKLOG_DRAINED_NO_LOSS", "Every produced event reached every stage after the load ended", "registration: accepted = confirmed = outbox = inbox; metadata: every revision in Kafka and the fence at the database revision", unitsNote("noLoss", (u) => u.workload === "registration" ? `acc ${u.accepted}/conf ${u.confirmed}/outbox ${u.outboxRows}/inbox ${u.inboxRows}` : `updates ${u.updates}, CDC ${u.cdcRecordsForPool}, missing ${u.missingRevisions?.length}, fence ${u.fenceEqualsRevision ? "=" : "!="} revision`), verdict(all("noLoss"), !anyRun || ran.length === 0 || kafkaGap), `${SRC.pg}; ${SRC.kafka}; ${SRC.notifdb}`),
    I("NO_DUPLICATE_EFFECT", "No duplicate effect", "intents = distinct intents = confirmations; no duplicate active registration; no invalid or dead-lettered CDC record", unitsNote("dup", (u) => u.workload === "registration" ? `intents ${u.intents}/${u.distinctIntents} distinct, duplicate active ${u.duplicateActive}` : `invalid ${u.cdcInvalid}, dlt ${u.dlt}`), verdict(all("noDuplicateEffect"), !anyRun || ran.length === 0), `${SRC.notifdb}; ${SRC.counters}`),
    I("LAG_RETURNED", "Consumer lag and connector lag returned to about zero", "both consumer groups at lag 0 and both slots below 1 MiB and active", unitsNote("lag", (u) => `cache ${u.final?.lagCache ?? "?"}, notif ${u.final?.lagNotif ?? "?"}, slot lag ${u.final?.slotLagCache ?? "?"}/${u.final?.slotLagOutbox ?? "?"} B in ${u.lagsZeroMs !== null && u.lagsZeroMs !== undefined ? Math.round(u.lagsZeroMs / 1000) + " s" : "NOT reached"}`), verdict(all("lagReturned"), !anyRun || ran.length === 0), `${SRC.kafka}; ${SRC.pg}`),
    I("OFFERED_LOAD_DELIVERED", "The offered rate was delivered", "0 dropped iterations, at most 2 % late starts, 0 errors", unitsNote("delivered", (u) => `dropped ${u.gen?.dropped}, late ${u.gen?.lateStarts}/${u.gen?.ticks}, max late ${u.gen?.maxLateMs} ms, errors ${u.http?.errorCount}${u.opErrors ? `, op errors ${u.opErrors}` : ""}`), all("delivered") ? "PASS" : "INCONCLUSIVE", "lab open-loop generator"),
    I("SAFETY_LIMITS_RESPECTED", "The guard never fired", "host load <= 14 and retained WAL <= 256 MiB in every unit", unitsNote("safe", (u) => `peak load ${u.peaks?.load1 ?? "?"}, retained ${u.peaks ? Math.round((u.peaks.retainedWalBytes ?? 0) / 1024) : "?"} KiB`) + (skipped.length ? `; skipped: ${skipped.map(label).join(", ")}` : ""), all("safe") && !skipped.length ? "PASS" : "INCONCLUSIVE", "lab guard (uptime load, pg_replication_slots)"),
    I("FENCE_MONOTONIC", "The Redis fence ended at the database revision", "fence = revision for every updated event", metas.length ? metas.map((u) => `${label(u)} ${u.fenceEqualsRevision ? "equal" : "DIFFERENT"}`).join("; ") : "no metadata unit ran", metas.length ? verdict(metas.every((u) => u.ok.fence), false) : "NOT RUN", SRC.state),
  ].map((i) => (gaps("noLoss").length && i.id === "BACKLOG_DRAINED_NO_LOSS" ? { ...i, observed: `${i.observed} [failed: ${gaps("noLoss").join(", ")}]` } : i));
}
