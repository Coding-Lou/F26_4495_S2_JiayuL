// E18: cost and amplification of the revision / outbox triggers and of REPLICA IDENTITY FULL.
import { num } from "../lib/params.js";
import { lat, stage, until, iso, cdcState } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { Blocked } from "./common.js";
import { compareSamples, median, mean, pct, signsAgree, flattenMetrics } from "../lib/events/compare.js";
import { fetchParticipantsRetry, I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence, envelope, CDC_TOPIC, cdcRecordsFor } from "./events-common.js";

const common = { kind: "events", group: "events" };
const r1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const r3 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 1000) / 1000);
export const VARIANTS = Object.freeze(["BARE", "OUTBOX", "TRIGGERS", "FULL"]);
export const META_VARIANTS = Object.freeze(["BARE", "TRIGGERS", "FULL"]);
export const VARIANT_MEANING = Object.freeze({
  BARE: "no trigger, REPLICA IDENTITY DEFAULT, no domain outbox row (the registration statements only)",
  OUTBOX: "BARE + the registration_domain_outbox insert (migration V5)",
  TRIGGERS: "OUTBOX + the revision (BEFORE) and cache-outbox (AFTER) triggers of migration V4, REPLICA IDENTITY DEFAULT",
  FULL: "TRIGGERS + REPLICA IDENTITY FULL = the production shape",
});

/** The order of a rotated list for round r (0-based), so no variant is always first. Pure; tested. */
export const rotated = (list, r) => list.map((_, i) => list[(i + r) % list.length]);

/** Increments between consecutive variants: [{ from, to }]. Pure; tested. */
export const increments = (variants) => variants.slice(1).map((v, i) => ({ from: variants[i], to: v }));

/** Idle WAL rate (bytes per second) from two WAL positions and the database clock. Pure; tested. */
export function idleRate(a, b) { const s = (b.dbClockMs - a.dbClockMs) / 1000; return s > 0 ? (b.lsnBytes - a.lsnBytes) / s : null; }

/** WAL bytes attributable to the workload: total minus the idle rate times the window. Pure; tested. */
export function attributedWal(total, rateBps, windowSec) { return Number.isFinite(total) && Number.isFinite(rateBps) ? total - rateBps * windowSec : null; }

/** What the CDC records of a seat-change workload look like. Pure; tested. */
export function classifySeatRecords(records) {
  let updates = 0, withBefore = 0, revisionUnchanged = 0, seatsChanged = 0, creates = 0, others = 0;
  for (const r of records) {
    const e = envelope(r);
    if (!e) { others++; continue; }
    if (e.op === "c" || e.op === "r") { creates++; continue; }
    if (e.op !== "u") { others++; continue; }
    updates++;
    if (e.before) { withBefore++; if (e.before.revision === e.after?.revision) revisionUnchanged++; if (e.before.seats_taken !== e.after?.seats_taken) seatsChanged++; }
  }
  return { updates, withBefore, revisionUnchanged, seatsChanged, creates, others };
}

async function e18(ctx, method, path, timeoutMs = 120_000) {
  const r = ctx.cl.replicas[0];
  try {
    const res = await fetch(`${r.url}/internal/perf-lab/events/e18${path}`, { method, headers: { "X-Perf-Lab-Key": ctx.cfg.faultKey }, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text(); let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
    return { status: res.status, json };
  } catch (err) { return { status: 0, json: null, error: err.name }; }
}

const countersOf = async (ctx) => Object.fromEntries(await Promise.all(ctx.cl.active().map(async (r) => [r.name, (await cdcState(ctx.cfg, r))?.counters ?? null])));
const cdelta = (a, b, k) => Object.keys(b).reduce((s, n) => s + ((b[n]?.[k] ?? 0) - (a[n]?.[k] ?? 0)), 0);
const handled = (c) => Object.values(c).reduce((s, x) => s + (x ? ["applied", "noop", "irrelevant", "tombstones", "invalid"].reduce((a, k) => a + (x[k] ?? 0), 0) : 0), 0);

export const E18 = {
  ...common, id: "E18", key: "trigger-overhead", title: "Trigger overhead and amplification", dashboard: "cdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-cdc", "outbox-cdc"], maxRunningMs: 1_500_000,
  pipelines: ["cdc-cache", "domain-outbox"], highlight: ["postgres", "wal", "debezium", "kafka", "consumer"],
  faults: [{ component: "postgres", action: "scratch benchmark in the dedicated schema perflab_e18 (copies of the tables, the live trigger definitions recreated on them, REPLICA IDENTITY toggled on the COPY only); dropped at the end", mechanism: "POST /internal/perf-lab/events/e18/{setup,run,teardown} on the activity-service (lab endpoint, behind activity.perf-lab.enabled and the lab key); production tables, triggers and replica identity are never altered" }],
  summary: "Part A runs real registrations and metadata updates through the live pipeline and measures what one registration costs the system: WAL bytes, change records captured by Debezium, invalidation work done by the cache consumer, outbox growth, revision changes. Part B measures the cost of each mechanism in isolation (domain outbox insert, revision and cache-outbox triggers, REPLICA IDENTITY FULL) on a scratch copy of the tables in a lab-owned schema, with the same statements as the application, interleaved over several rounds. The verdict rests on invariants (seat changes never advance the revision or invalidate a cache; metadata changes invalidate exactly once; production objects untouched); the overhead numbers are measurements.",
  architecture: "Three mechanisms ride on every registration. (1) V5 inserts one registration_domain_outbox row in the same transaction. (2) V4's BEFORE UPDATE trigger recomputes the revision by comparing the cacheable columns (a seats_taken change leaves it unchanged) and its AFTER trigger writes cache_invalidation_outbox only when the revision moved. (3) REPLICA IDENTITY FULL on group_events puts the whole old row in the WAL record of every UPDATE so that Debezium can send a before image; the consequence is that a seats_taken update, irrelevant to the cache, still produces one change record that the cache consumer reads and discards ('irrelevant'). Part A counts exactly these effects on the live system. Part B toggles them one at a time on scratch copies (variants BARE, OUTBOX, TRIGGERS, FULL for the registration transaction; BARE, TRIGGERS, FULL for a metadata update) and compares transaction latency and WAL bytes per transaction.",
  concepts: ["write amplification", "WAL volume", "REPLICA IDENTITY FULL", "trigger overhead", "irrelevant change records", "scratch benchmark"],
  params: [num("registrations", "Registrations through the real API (Part A)", 100, 40, 300, { unit: "users", presets: [60, 100, 200] }), num("ratePerSec", "Registration and update rate", 5, 1, 10, { unit: "per second" }), num("metadataUpdates", "Metadata updates through the live pipeline (Part A)", 40, 10, 100, { unit: "updates" }), num("scratchTx", "Scratch transactions per variant and round (Part B)", 200, 100, 1000, { unit: "transactions" }), num("rounds", "Scratch rounds (variants rotate)", 4, 1, 6, { unit: "rounds" })],
  presetSets: [{ label: "100 registrations, 4 rounds of 200", params: { registrations: 100, ratePerSec: 5, metadataUpdates: 40, scratchTx: 200, rounds: 4 } }, { label: "quick", params: { registrations: 40, ratePerSec: 5, metadataUpdates: 10, scratchTx: 100, rounds: 1 } }],
  invariants: meta([
    ["SEAT_CHANGES_DO_NOT_ADVANCE_REVISION", "A seats_taken change never advances the revision", "revision unchanged after N registrations; every change record has before.revision = after.revision; scratch TRIGGERS/FULL revision delta 0"],
    ["NO_UNNECESSARY_INVALIDATION", "Seat changes cause no cache invalidation", "no cache_invalidation_outbox row, consumer applied delta 0, irrelevant delta = N, Redis fence unchanged"],
    ["METADATA_CHANGE_INVALIDATES_ONCE", "A metadata change invalidates exactly once", "M updates: revision +M, M cache outbox rows, M change records, consumer applied delta M"],
    ["OUTBOX_EVENT_FOR_EVERY_COMMIT", "One domain outbox row per confirmed registration", "outbox rows = confirmed = N"],
    ["AMPLIFICATION_MEASURED", "Change records and WAL per registration were measured", "records per registration, WAL bytes per registration (idle baseline subtracted)"],
    ["OVERHEAD_MEASURED", "Latency and WAL per transaction measured for every scratch variant", "every variant and round returned its full sample"],
    ["PRODUCTION_UNTOUCHED", "Only the scratch schema was used and it was dropped", "group_events keeps REPLICA IDENTITY FULL and its enabled triggers; schema perflab_e18 gone"],
  ]),
  sourceFiles: [FILES.v5, "Project/Backend/activity-service/src/main/resources/db/migration/V4__event_revision_and_cache_outbox.sql", "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab/TriggerCostLabController.java", FILES.cdcConsumer, FILES.cdcParser, "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RegistrationFulfillmentService.java"],
  tests: [TESTS.lab, "Project/Backend/activity-service/src/test/java/com/jay/outdoor/activity/perflab/TriggerCostLabControllerTests.java", TESTS.cdc],
  limitations: [...EVENT_LIMITATIONS,
    "Part B is a lab-only reproduction: the same statements as RegistrationFulfillmentService (insert PENDING, reserve a seat, confirm, insert the domain outbox row) run as separate transactions on scratch copies in the schema perflab_e18, through the activity-service's own connection pool. Latency is measured in that JVM around each transaction (database-side cost plus the JDBC round trips on the Docker network, without HTTP, Redis or the stream) and is labelled so; it is not the registration latency a user sees.",
    "The trigger bodies and trigger definitions of the scratch tables are read from the LIVE database catalog (pg_get_*def) and recreated in the scratch schema, so they cannot drift from the migrations; the scratch table has no foreign keys and a single hot event row (the same row every registration updates in production).",
    "WAL per transaction is the difference of pg_current_wal_insert_lsn() around each transaction. A transaction that is the first to touch a page after a checkpoint also writes a full-page image (8 KB); the medians are robust to that, the means are not, both are reported, and 50 warm-up transactions per call are discarded.",
    "Part A WAL per registration is the whole PostgreSQL INSTANCE's WAL growth during the run minus an idle baseline measured twice (before and after): it therefore includes the downstream consumer's writes to notification_db (inbox, projection, intent) and any full-page images written because a checkpoint fell inside the window, so it is an upper bound of the activity-service's own share. Part B isolates that share (activity transaction only).",
    "pg_stat_statements is not installed; 'statements' are counted from the application's SQL (4 per registration transaction, 1 per metadata update) plus the trigger-internal statements the scratch run observes (rows written to the outboxes), not from a statement-level profiler.",
    "REPLICA IDENTITY is switched only on the scratch copy. The WAL cost of FULL on the real group_events table is therefore inferred from the scratch difference (TRIGGERS to FULL), not from toggling production.",
    "No optimisation of the product was made or needed on the evidence of this run (see the result's findings).",
  ],
  async prepare(ctx) {
    const x = ctx.ed.e18 = {};
    const st = await e18(ctx, "GET", "/state", 20_000);
    if (st.status === 404) throw new Blocked("the activity-service has no E18 scratch endpoint (HTTP 404): it runs an older image. Rebuild it (docker compose build activity-service) and recreate the replicas.");
    if (st.status !== 200) throw new Blocked(`the E18 lab endpoint answered HTTP ${st.status}; check the lab key and the lab flag of the activity-service.`);
    x.before = await ctx.ed.pgx.tableOids();
    ctx.onCleanup(async () => { try { await e18(ctx, "POST", "/teardown", 60_000); } catch { /* the schema state is verified in the invariants */ } });
    await e18(ctx, "POST", "/teardown", 60_000);   // a scratch schema left by an interrupted earlier run
    await ctx.provisionUsers(ctx.params.registrations);
    x.evA = await ctx.edEvent("E18 registrations", ctx.params.registrations + 20);
    x.evB = await ctx.edEvent("E18 metadata updates", 50);
    ctx.tl(`live group_events: REPLICA IDENTITY ${x.before.replicaIdentity === "f" ? "FULL" : x.before.replicaIdentity}, ${x.before.enabledTriggers} enabled user triggers`);
  },
  async warmup(ctx) {
    const x = ctx.ed.e18;
    await fetchParticipantsRetry(ctx, ctx.params.registrations); await ctx.client.warm(8);
    for (const r of ctx.cl.active()) { await ctx.cl.read(r, x.evA.id); await ctx.cl.read(r, x.evB.id); }
  },
  async run(ctx) {
    const x = ctx.ed.e18, { pgx, kafka } = ctx.ed, p = ctx.params, N = p.registrations, M = p.metadataUpdates, interval = 1000 / p.ratePerSec;
    // ---- idle baseline of the WAL rate (before)
    ctx.progress("RUNNING", 0, 6, "Idle WAL baseline");
    await sleep(3000, ctx.signal);
    const i0 = await pgx.walStat(); await sleep(20_000, ctx.signal); const i1 = await pgx.walStat();
    x.idleBefore = { rateBps: idleRate(i0, i1), windowSec: (i1.dbClockMs - i0.dbClockMs) / 1000 };
    // ---- Part A1: registrations through the real API
    ctx.progress("RUNNING", 1, 6, `Part A: ${N} registrations at ${p.ratePerSec}/s`);
    const a = x.a1 = {};
    a.dbBefore = await pgx.groupEvent(x.evA.id); a.cacheOutboxBefore = await pgx.cacheOutboxByEvent(x.evA.id); a.domainBefore = (await pgx.outboxByGroupEvent(x.evA.id)).length;
    a.cdcStart = await kafka.endOffsets(CDC_TOPIC); a.countersBefore = await countersOf(ctx); a.fenceBefore = (await ctx.cl.state(ctx.cl.active()[0], x.evA.id))?.l2?.fence ?? null;
    a.wal0 = await pgx.walStat(); a.db0 = await pgx.dbStats(); a.t0 = Date.now();
    for (let i = 0; i < N && !ctx.stopped; i++) { const t = Date.now(); await ctx.join(ctx.participants[i], x.evA, { track: false }); ctx.progress("RUNNING", i, N, "Part A registrations"); await sleep(Math.max(0, interval - (Date.now() - t)), ctx.signal); }
    await ctx.resolveUncertain();
    a.accepted = ctx.acceptedSet(x.evA).size;
    const conf = await until(async () => (await pgx.registrationCounts(x.evA.id)).confirmed >= a.accepted, { timeoutMs: 90_000, everyMs: 1000, signal: ctx.signal });
    a.confirmedAt = conf ? Date.now() : null;
    const seen = await until(async () => handled(await countersOf(ctx)) - handled(a.countersBefore) >= a.accepted ? true : null, { timeoutMs: 60_000, everyMs: 1000, signal: ctx.signal });
    a.consumerCaughtUp = Boolean(seen);
    await sleep(2500, ctx.signal);
    a.wal1 = await pgx.walStat(); a.db1 = await pgx.dbStats(); a.t1 = Date.now();
    a.dbAfter = await pgx.groupEvent(x.evA.id); a.regs = await pgx.registrationCounts(x.evA.id); a.cacheOutboxAfter = await pgx.cacheOutboxByEvent(x.evA.id);
    a.domainAfter = (await pgx.outboxByGroupEvent(x.evA.id)).filter((o) => o.type === "RegistrationConfirmed").length;
    a.countersAfter = await countersOf(ctx); a.fenceAfter = (await ctx.cl.state(ctx.cl.active()[0], x.evA.id))?.l2?.fence ?? null;
    a.cdcEnd = await kafka.endOffsets(CDC_TOPIC);
    a.kafka = await cdcRecordsFor(ctx, x.evA.id, a.cdcStart);
    a.records = classifySeatRecords(a.kafka.records);
    a.physical = Object.keys(a.cdcEnd).reduce((s, k) => s + (a.cdcEnd[k] - (a.cdcStart[k] ?? 0)), 0);
    // ---- Part A2: metadata updates through the live pipeline
    ctx.progress("RUNNING", 2, 6, `Part A: ${M} metadata updates`);
    const b = x.b = {};
    b.dbBefore = await pgx.groupEvent(x.evB.id); b.cacheOutboxBefore = await pgx.cacheOutboxByEvent(x.evB.id);
    b.cdcStart = await kafka.endOffsets(CDC_TOPIC); b.countersBefore = await countersOf(ctx);
    for (const r of ctx.cl.active()) await ctx.cl.read(r, x.evB.id);
    b.wal0 = await pgx.walStat(); b.t0 = Date.now(); b.lastRevision = null; b.done = 0;
    for (let i = 0; i < M && !ctx.stopped; i++) { const t0 = Date.now(); const tr = await touch(ctx, ctx.cl.active()[i % 2], x.evB.id); if (tr.ok) { b.done++; b.lastRevision = tr.revision; } await sleep(Math.max(0, interval - (Date.now() - t0)), ctx.signal); }
    const conv = b.lastRevision ? await observeConvergence(ctx, x.evB.id, b.lastRevision, { timeoutMs: 30_000, everyMs: 50 }) : null;
    b.converged = Boolean(conv?.converged);
    await until(async () => cdelta(b.countersBefore, await countersOf(ctx), "applied") >= b.done ? true : null, { timeoutMs: 60_000, everyMs: 1000, signal: ctx.signal });
    await sleep(2500, ctx.signal);
    b.wal1 = await pgx.walStat(); b.t1 = Date.now();
    b.dbAfter = await pgx.groupEvent(x.evB.id); b.cacheOutboxAfter = await pgx.cacheOutboxByEvent(x.evB.id); b.countersAfter = await countersOf(ctx);
    b.cdcEnd = await kafka.endOffsets(CDC_TOPIC); b.kafka = await cdcRecordsFor(ctx, x.evB.id, b.cdcStart); b.records = classifySeatRecords(b.kafka.records);
    // ---- idle baseline (after)
    ctx.progress("RUNNING", 3, 6, "Idle WAL baseline (after)");
    const j0 = await pgx.walStat(); await sleep(20_000, ctx.signal); const j1 = await pgx.walStat();
    x.idleAfter = { rateBps: idleRate(j0, j1), windowSec: (j1.dbClockMs - j0.dbClockMs) / 1000 };
    // ---- Part B: scratch benchmark
    ctx.progress("RUNNING", 4, 6, "Part B: scratch benchmark");
    const sb = x.scratch = { setup: null, runs: [], failed: null };
    const setup = await e18(ctx, "POST", "/setup", 120_000);
    sb.setup = setup.json; if (setup.status !== 200) { sb.failed = `setup HTTP ${setup.status}`; return; }
    // Round 0 is discarded: every variant once, so the JVM's statement caches and the page cache are warm for all of them.
    for (const [kind, list] of [["registration", VARIANTS], ["metadata", META_VARIANTS]]) for (const v of list) { if (ctx.stopped) break; await e18(ctx, "POST", `/run?variant=${v}&kind=${kind}&count=100&warmup=50`, 120_000); }
    for (let r = 0; r < p.rounds && !ctx.stopped; r++) {
      for (const [kind, list] of [["registration", VARIANTS], ["metadata", META_VARIANTS]]) for (const v of rotated(list, r)) {
        if (ctx.stopped) break;
        ctx.progress("RUNNING", 4 + r / p.rounds, 6, `Part B round ${r + 1}/${p.rounds}: ${kind} ${v}`);
        const res = await e18(ctx, "POST", `/run?variant=${v}&kind=${kind}&count=${p.scratchTx}&warmup=50&samples=true`, 120_000);
        if (res.status !== 200) { sb.failed = `${kind} ${v} round ${r + 1}: HTTP ${res.status}`; break; }
        sb.runs.push({ round: r + 1, kind, variant: v, ...res.json });
      }
      if (sb.failed) break;
    }
    const td = await e18(ctx, "POST", "/teardown", 60_000);
    sb.teardown = td.json;
    x.after = await pgx.tableOids();
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e18, rec = ctx.ed.rec, p = ctx.params, N = p.registrations, M = p.metadataUpdates, a = x.a1 ?? {}, b = x.b ?? {}, sb = x.scratch ?? { runs: [] };
    // ---------- Part A numbers
    const idle = mean([x.idleBefore?.rateBps, x.idleAfter?.rateBps].filter(Number.isFinite));
    const walA = a.wal0 && a.wal1 ? { lsn: a.wal1.lsnBytes - a.wal0.lsnBytes, bytes: a.wal1.bytes - a.wal0.bytes, records: a.wal1.records - a.wal0.records, fpi: a.wal1.fpi - a.wal0.fpi, sec: (a.wal1.dbClockMs - a.wal0.dbClockMs) / 1000 } : null;
    const walB = b.wal0 && b.wal1 ? { lsn: b.wal1.lsnBytes - b.wal0.lsnBytes, records: b.wal1.records - b.wal0.records, fpi: b.wal1.fpi - b.wal0.fpi, sec: (b.wal1.dbClockMs - b.wal0.dbClockMs) / 1000 } : null;
    const perReg = walA ? attributedWal(walA.lsn, idle, walA.sec) / (a.accepted || 1) : null;
    const perMeta = walB ? attributedWal(walB.lsn, idle, walB.sec) / (b.done || 1) : null;
    const recordsPerReg = a.records && a.accepted ? (a.physical / a.accepted) : null;
    const dApplied = a.countersAfter ? cdelta(a.countersBefore, a.countersAfter, "applied") : null, dIrr = a.countersAfter ? cdelta(a.countersBefore, a.countersAfter, "irrelevant") : null, dNoop = a.countersAfter ? cdelta(a.countersBefore, a.countersAfter, "noop") : null;
    const bApplied = b.countersAfter ? cdelta(b.countersBefore, b.countersAfter, "applied") : null, bIrr = b.countersAfter ? cdelta(b.countersBefore, b.countersAfter, "irrelevant") : null;
    x.partA = {
      registrations: { accepted: a.accepted, confirmed: a.regs?.confirmed, seatsTaken: a.dbAfter?.seatsTaken, revisionBefore: a.dbBefore?.revision, revisionAfter: a.dbAfter?.revision, cacheOutboxRowsBefore: a.cacheOutboxBefore?.rows, cacheOutboxRowsAfter: a.cacheOutboxAfter?.rows, domainOutboxRows: a.domainAfter,
        changeRecordsForTheEvent: a.records?.updates, changeRecordsInTopic: a.physical, changeRecordsWithBeforeImage: a.records?.withBefore, recordsWithRevisionUnchanged: a.records?.revisionUnchanged, recordsWithSeatsChanged: a.records?.seatsChanged, consumerApplied: dApplied, consumerIrrelevant: dIrr, consumerNoop: dNoop, fenceBefore: a.fenceBefore, fenceAfter: a.fenceAfter,
        changeRecordsPerRegistration: r3(recordsPerReg), walBytesPerRegistrationAttributed: r1(perReg), walWholeWindow: walA, idleWalBytesPerSec: r1(idle) },
      metadata: { done: b.done, revisionBefore: b.dbBefore?.revision, revisionAfter: b.dbAfter?.revision, cacheOutboxRowsBefore: b.cacheOutboxBefore?.rows, cacheOutboxRowsAfter: b.cacheOutboxAfter?.rows, changeRecordsForTheEvent: b.records?.updates, consumerApplied: bApplied, consumerIrrelevant: bIrr, converged: b.converged, walBytesPerUpdateAttributed: r1(perMeta), walWholeWindow: walB, changeRecordsPerUpdate: b.done ? r3((b.records?.updates ?? 0) / b.done) : null },
    };
    // ---------- Part B statistics
    const runs = sb.runs ?? [];
    const pick = (kind, v, f) => runs.filter((r) => r.kind === kind && r.variant === v).flatMap((r) => r[f] ?? []);
    const stats = {};
    const rows = [];
    for (const [kind, list] of [["registration", VARIANTS], ["metadata", META_VARIANTS]]) {
      for (const v of list) {
        const lt = pick(kind, v, "latencyMicros").map((u) => u / 1000), wb = pick(kind, v, "walBytes");
        const one = runs.find((r) => r.kind === kind && r.variant === v);
        rows.push({ kind, variant: v, n: lt.length, rounds: runs.filter((r) => r.kind === kind && r.variant === v).length, latencyMs: lt.length ? { n: lt.length, p50: r3(pct(lt, 50)), p95: r3(pct(lt, 95)), p99: r3(pct(lt, 99)), max: r3(pct(lt, 100)) } : null, latencyMean: r3(mean(lt)), walBytes: { p50: pct(wb, 50), p95: pct(wb, 95), mean: r1(mean(wb)), max: pct(wb, 100), n: wb.length }, replicaIdentity: one?.replicaIdentity ?? null, triggersEnabled: one?.triggersEnabled ?? null, domainOutboxInsert: one?.domainOutboxInsert ?? null, statementsPerTransaction: one?.statementsPerTransaction ?? null, rowsAfter: one?.rowsAfter ?? null, meaning: kind === "registration" ? VARIANT_MEANING[v] : (v === "BARE" ? "one title UPDATE, no trigger, identity DEFAULT" : v === "TRIGGERS" ? "one title UPDATE with the V4 triggers (revision +1, one cache_invalidation_outbox row), identity DEFAULT" : "the production shape: triggers + REPLICA IDENTITY FULL") });
      }
      stats[kind] = increments(list).map(({ from, to }) => {
        const a1 = pick(kind, from, "latencyMicros").map((u) => u / 1000), b1 = pick(kind, to, "latencyMicros").map((u) => u / 1000), aw = pick(kind, from, "walBytes"), bw = pick(kind, to, "walBytes");
        const rounds = [...new Set(runs.filter((r) => r.kind === kind).map((r) => r.round))].sort((m, n) => m - n);
        const roundDiffs = rounds.map((rd) => { const f = runs.filter((r) => r.kind === kind && r.variant === from && r.round === rd).flatMap((r) => r.latencyMicros ?? []), t = runs.filter((r) => r.kind === kind && r.variant === to && r.round === rd).flatMap((r) => r.latencyMicros ?? []); return f.length && t.length ? r3((median(t) - median(f)) / 1000) : null; });
        const lc = compareSamples(a1, b1, { pLimit: 0.01, digits: 3 }); lc.roundDiffsMs = roundDiffs; lc.signsAgree = signsAgree(roundDiffs.filter((v) => v !== null)); lc.resolvedAcrossRounds = lc.resolved && lc.signsAgree;
        return { from, to, latency: lc, walMedianDelta: aw.length && bw.length ? median(bw) - median(aw) : null, walMeanDelta: aw.length && bw.length ? r1(mean(bw) - mean(aw)) : null, walBytes: { from: { p50: pct(aw, 50), n: aw.length }, to: { p50: pct(bw, 50), n: bw.length } } };
      });
    }
    x.scratchStats = { rows, increments: stats };
    const full = rows.find((r) => r.kind === "registration" && r.variant === "FULL"), bare = rows.find((r) => r.kind === "registration" && r.variant === "BARE");
    // ---------- result record
    rec.comparison = {
      title: "Cost of each mechanism, measured on a scratch copy (same statements as the application, variants rotated over rounds)",
      variants: rows.map((r) => ({ name: `${r.kind}:${r.variant}`, unsafeBaseline: false, metrics: { transactions: r.n, rounds: r.rounds, latencyMsP50: r.latencyMs?.p50 ?? null, latencyMsP95: r.latencyMs?.p95 ?? null, latencyMsP99: r.latencyMs?.p99 ?? null, latencyMsMean: r.latencyMean, walBytesP50: r.walBytes.p50, walBytesP95: r.walBytes.p95, walBytesMean: r.walBytes.mean, statementsPerTransaction: r.statementsPerTransaction, replicaIdentity: r.replicaIdentity, triggersEnabled: r.triggersEnabled, meaning: r.meaning } })),
      increments: stats, partA: x.partA,
      verdictNote: `Part A (live): one registration = ${r3(recordsPerReg) ?? "n/a"} change record(s) in Kafka (all irrelevant to the cache: consumer irrelevant +${dIrr}, applied +${dApplied}), ${a.domainAfter ?? "n/a"} domain outbox row(s) for ${a.accepted ?? "n/a"} registrations, 0 cache outbox rows, revision ${a.dbBefore?.revision} -> ${a.dbAfter?.revision}, about ${r1(perReg) ?? "n/a"} WAL bytes. Part B (scratch): ${full && bare ? `registration transaction median ${bare.latencyMs?.p50} ms (BARE) to ${full.latencyMs?.p50} ms (FULL), WAL median ${bare.walBytes.p50} to ${full.walBytes.p50} bytes` : "incomplete"}.`,
    };
    Object.assign(rec.kpis, { httpAccepted: a.accepted ?? null, confirmedRegistrations: a.regs?.confirmed ?? null, expectedLogicalEvents: N, committedOutboxRows: a.domainAfter ?? null, physicalKafkaRecords: a.physical ?? null, cdcCapturedEvents: a.records ? a.records.updates + (b.records?.updates ?? 0) : null, fenceAdvancements: bApplied });
    rec.latencyMs.semantics = "E18 measures cost, not propagation latency: transaction latency per variant is in comparison.variants (milliseconds, measured in the activity-service JVM around each scratch transaction).";
    rec.latencyMs.commitToFence = null; rec.latencyMs.endToEnd = null;
    rec.series.push({ name: "walBytesPerTransaction.registration", unit: "bytes (median per variant)", points: rows.filter((r) => r.kind === "registration").map((r) => [r.variant, r.walBytes.p50]), source: "pg_current_wal_insert_lsn() before and after each scratch transaction" });
    rec.series.push({ name: "latencyMsP50.registration", unit: "ms (median per variant)", points: rows.filter((r) => r.kind === "registration").map((r) => [r.variant, r.latencyMs?.p50 ?? null]), source: "JVM nanoTime around each scratch transaction" });
    rec.trace.push({ label: "registration (live)", eventId: x.evA?.id ?? null, notes: `${a.accepted} registrations; ${r3(recordsPerReg)} change records each; consumer irrelevant +${dIrr}`, stages: [stage("business_tx_commit", a.t0 ?? null, "lab: first registration of Part A sent"), stage("cdc_captured", a.t1 ?? null, "lab: last change record observed"), stage("outbox_row", null, "domain outbox rows counted, not timed")] });
    for (const r of rows.filter((q) => q.kind === "registration")) eov(ctx, `SCRATCH_${r.variant}`, r.meaning, `n ${r.n}, latency p50 ${r.latencyMs?.p50} ms p95 ${r.latencyMs?.p95} ms p99 ${r.latencyMs?.p99} ms, WAL p50 ${r.walBytes.p50} B (mean ${r.walBytes.mean}, p95 ${r.walBytes.p95}), ${r.statementsPerTransaction} statements`);
    for (const r of rows.filter((q) => q.kind === "metadata")) eov(ctx, `SCRATCH_META_${r.variant}`, r.meaning, `n ${r.n}, latency p50 ${r.latencyMs?.p50} ms p95 ${r.latencyMs?.p95} ms, WAL p50 ${r.walBytes.p50} B (mean ${r.walBytes.mean}), rows after ${JSON.stringify(r.rowsAfter)}`);
    for (const k of ["registration", "metadata"]) for (const inc of stats[k] ?? []) eov(ctx, `INCREMENT_${k}_${inc.from}_to_${inc.to}`, "difference of medians, bootstrap 95 % interval, Mann-Whitney", `latency ${inc.latency.diffMedian} ms (CI ${inc.latency.ciLo}..${inc.latency.ciHi}, p ${inc.latency.pValue}, ${inc.latency.resolvedAcrossRounds ? inc.latency.direction : inc.latency.resolved ? "pooled difference significant but the sign changes between rounds: not resolved (drift)" : "not resolved"}; per-round differences ${JSON.stringify(inc.latency.roundDiffsMs)} ms); WAL median ${inc.walMedianDelta} B, mean ${inc.walMeanDelta} B`);
    eov(ctx, "PART_A_REGISTRATIONS", `${N} accepted and confirmed; 1 change record each, all irrelevant`, JSON.stringify(x.partA.registrations));
    eov(ctx, "PART_A_METADATA", `${M} updates, each one invalidation`, JSON.stringify(x.partA.metadata));
    rec.notes.push(`Idle WAL rate ${r1(idle)} B/s (before ${r1(x.idleBefore?.rateBps)}, after ${r1(x.idleAfter?.rateBps)}; windows ${r1(x.idleBefore?.windowSec)} s and ${r1(x.idleAfter?.windowSec)} s).`);
    rec.notes.push("Findings: see comparison.verdictNote and the invariants; no product change was needed or made unless a finding below says otherwise.");
    ctx.ed.summary = `Part A: ${a.accepted ?? "?"} registrations -> ${r3(recordsPerReg) ?? "?"} change records each (consumer irrelevant +${dIrr}, applied +${dApplied}), revision ${a.dbBefore?.revision}->${a.dbAfter?.revision}, ~${r1(perReg) ?? "?"} WAL B each; ${M} metadata updates -> revision +${(b.dbAfter?.revision ?? 0) - (b.dbBefore?.revision ?? 0)}, ${(b.cacheOutboxAfter?.rows ?? 0) - (b.cacheOutboxBefore?.rows ?? 0)} outbox rows. Part B: ${full && bare ? `registration p50 ${bare.latencyMs?.p50} -> ${full.latencyMs?.p50} ms, WAL p50 ${bare.walBytes.p50} -> ${full.walBytes.p50} B (BARE -> FULL)` : "incomplete"}`;
    // ---------- invariants
    const scratchOk = !sb.failed && rows.every((r) => r.n >= p.scratchTx * p.rounds * 0.9);
    const trig = (kind, v) => runs.filter((r) => r.kind === kind && r.variant === v);
    const scratchRevisionZero = ["TRIGGERS", "FULL"].every((v) => trig("registration", v).length > 0 && trig("registration", v).every((r) => r.rowsAfter?.revisionDelta === 0 && r.rowsAfter?.cacheOutboxRowsDelta === 0));
    const scratchMetaOnce = ["TRIGGERS", "FULL"].every((v) => trig("metadata", v).length > 0 && trig("metadata", v).every((r) => r.rowsAfter?.revisionDelta === r.rowsAfter?.transactionsRun && r.rowsAfter?.cacheOutboxRowsDelta === r.rowsAfter?.transactionsRun));
    const partA = a.dbAfter && a.dbBefore && a.records;
    const seatOk = partA && a.dbAfter.revision === a.dbBefore.revision && a.records.updates === a.accepted && a.records.withBefore === a.records.updates && a.records.revisionUnchanged === a.records.updates && a.records.seatsChanged === a.records.updates && scratchRevisionZero;
    const noInval = partA && a.cacheOutboxAfter.rows === a.cacheOutboxBefore.rows && dApplied === 0 && dIrr === a.accepted && a.fenceAfter === a.fenceBefore;
    const metaOk = b.dbAfter && b.dbBefore && b.dbAfter.revision - b.dbBefore.revision === b.done && b.cacheOutboxAfter.rows - b.cacheOutboxBefore.rows === b.done && b.records?.updates === b.done && bApplied === b.done && b.converged && scratchMetaOnce;
    const sameLive = x.before && x.after && x.before.replicaIdentity === x.after.replicaIdentity && x.before.enabledTriggers === x.after.enabledTriggers && x.after.scratchSchema === false;
    return [
      I("SEAT_CHANGES_DO_NOT_ADVANCE_REVISION", "A seats_taken change never advances the revision", "revision unchanged; every change record has before.revision = after.revision and a changed seats_taken; scratch TRIGGERS and FULL revision delta 0", partA ? `revision ${a.dbBefore.revision} -> ${a.dbAfter.revision} after ${a.accepted} registrations; ${a.records.updates} change records, ${a.records.withBefore} with a before image, ${a.records.revisionUnchanged} with revision unchanged, ${a.records.seatsChanged} with seats changed; scratch: ${scratchRevisionZero ? "revision delta 0 in every TRIGGERS/FULL run" : "NOT confirmed"}` : "Part A incomplete", verdict(Boolean(seatOk), !partA || sb.failed), `${SRC.pg}; ${SRC.kafka}`),
      I("NO_UNNECESSARY_INVALIDATION", "Seat changes cause no cache invalidation", "no cache outbox row, consumer applied delta 0, irrelevant delta = N, fence unchanged", partA ? `cache outbox rows ${a.cacheOutboxBefore.rows} -> ${a.cacheOutboxAfter.rows}; consumer applied +${dApplied}, noop +${dNoop}, irrelevant +${dIrr} (N ${a.accepted}); fence ${a.fenceBefore} -> ${a.fenceAfter}; consumer caught up: ${a.consumerCaughtUp}` : "Part A incomplete", verdict(Boolean(noInval) && a.consumerCaughtUp === true, !partA || a.consumerCaughtUp !== true && !noInval), `${SRC.pg}; ${SRC.counters}; ${SRC.state}`),
      I("METADATA_CHANGE_INVALIDATES_ONCE", "A metadata change invalidates exactly once", `${M} updates: revision +${M}, ${M} cache outbox rows, ${M} change records, consumer applied +${M}`, b.dbAfter ? `revision +${b.dbAfter.revision - b.dbBefore.revision}, cache outbox +${b.cacheOutboxAfter.rows - b.cacheOutboxBefore.rows}, change records ${b.records?.updates}, applied +${bApplied}, irrelevant +${bIrr}, fence/L1 converged ${b.converged}; scratch: ${scratchMetaOnce ? "one revision and one outbox row per update" : "NOT confirmed"}` : "Part A2 incomplete", verdict(Boolean(metaOk), !b.dbAfter || sb.failed), `${SRC.pg}; ${SRC.kafka}; ${SRC.counters}`),
      I("OUTBOX_EVENT_FOR_EVERY_COMMIT", "One domain outbox row per confirmed registration", `outbox rows = confirmed = ${N}`, `accepted ${a.accepted}, confirmed ${a.regs?.confirmed}, seats_taken ${a.dbAfter?.seatsTaken}, domain outbox rows ${a.domainAfter} (before ${a.domainBefore}), duplicate active ${a.regs?.duplicateActive}`, verdict(a.regs && a.accepted === N && a.regs.confirmed === N && a.domainAfter === N && a.dbAfter?.seatsTaken === N && a.regs.duplicateActive === 0, !a.regs), SRC.pg),
      I("AMPLIFICATION_MEASURED", "Change records and WAL per registration were measured", "records per registration and WAL bytes per registration (idle baseline subtracted)", `${r3(recordsPerReg) ?? "n/a"} change record(s) per registration; ${r1(perReg) ?? "n/a"} WAL bytes per registration (whole window ${walA?.lsn ?? "n/a"} B in ${r1(walA?.sec)} s, idle ${r1(idle)} B/s); per metadata update ${r1(perMeta) ?? "n/a"} B and ${x.partA.metadata.changeRecordsPerUpdate ?? "n/a"} record(s)`, verdict(recordsPerReg !== null && perReg !== null && Number.isFinite(perReg) && perMeta !== null, !walA || !walB), `${SRC.pg}; ${SRC.kafka}`),
      I("OVERHEAD_MEASURED", "Latency and WAL per transaction measured for every scratch variant", "every variant returned its sample in every round", rows.map((r) => `${r.kind}:${r.variant} n ${r.n}`).join("; ") + (sb.failed ? `; FAILED: ${sb.failed}` : ""), verdict(scratchOk, !sb.runs?.length), "activity-service lab endpoint (scratch schema)"),
      I("PRODUCTION_UNTOUCHED", "Only the scratch schema was used and it was dropped", "group_events keeps REPLICA IDENTITY FULL and its enabled triggers; the scratch schema is gone", x.before && x.after ? `before: identity ${x.before.replicaIdentity}, triggers ${x.before.enabledTriggers}; after: identity ${x.after.replicaIdentity}, triggers ${x.after.enabledTriggers}, scratch schema ${x.after.scratchSchema ? "STILL PRESENT" : "dropped"}` : "not read", verdict(Boolean(sameLive) && x.before.replicaIdentity === "f", !x.after), SRC.pg),
    ];
  },
};
