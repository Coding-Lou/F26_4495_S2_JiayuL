// E15: the polling relay (OUTBOX_RELAY) versus Debezium CDC for cache invalidation, measured with the same method.
import os from "node:os";
import { num } from "../lib/params.js";
import { Blocked } from "./common.js";
import { groupLag } from "../lib/events/fault.js";
import { lat, stage, until, iso, cdcState, measureClockOffset } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { makeClient } from "../lib/load.js";
import { parseProm } from "../lib/metrics.js";
import { compareSamples, median, pct, mean, signsAgree, mulberry32, flattenMetrics } from "../lib/events/compare.js";
import { makeModeSwitch } from "../lib/events/modeswitch.js";
import { makeHostStats, summariseStats } from "../lib/events/hoststats.js";
import { ensureStreaming, describeProblems, recordComponent } from "../lib/events/preflight.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence } from "./events-common.js";

const common = { kind: "events", group: "events" };
const RELAY = "OUTBOX_RELAY", CDC = "CDC";
const r1 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/** After-minus-before of the cache invalidation meters of one replica's actuator scrape (counters by source, lag timer). Pure; tested. */
export function invalidationMeters(samples) {
  const bySource = {};
  for (const s of samples) if (s.name === "otc_cache_invalidation_processed_total" && s.labels.source) bySource[s.labels.source] = (bySource[s.labels.source] ?? 0) + s.value;
  const one = (name) => samples.find((s) => s.name === name)?.value ?? null;
  return { bySource, lagCount: one("otc_cache_invalidation_lag_seconds_count"), lagSumSec: one("otc_cache_invalidation_lag_seconds_sum") };
}
export const meterDelta = (a, b) => {
  if (!a || !b) return null;
  const bySource = {};
  for (const k of new Set([...Object.keys(a.bySource), ...Object.keys(b.bySource)])) bySource[k] = (b.bySource[k] ?? 0) - (a.bySource[k] ?? 0);
  const dn = a.lagCount !== null && b.lagCount !== null ? b.lagCount - a.lagCount : null;
  return { bySource, lagCount: dn, lagMeanMs: dn && dn > 0 ? r1(((b.lagSumSec - a.lagSumSec) / dn) * 1000) : null };
};

/** Per-block summary of the update samples. Pure; tested. */
export function summariseBlock(samples) {
  const ok = samples.filter((s) => s.converged && !s.cold);
  return {
    updates: samples.length, converged: samples.filter((s) => s.converged).length, cold: samples.filter((s) => s.cold).length,
    fence: lat(ok.map((s) => s.fenceMs)), other: lat(ok.map((s) => s.otherMs)), origin: lat(ok.map((s) => s.originMs)), both: lat(ok.map((s) => s.bothMs)),
  };
}

async function readRetry(ctx, r, id) {
  for (let i = 0; i < 2; i++) { const res = await ctx.cl.read(r, id); if (res.status === 200) return res; await sleep(150, ctx.signal); }
  return null;
}
async function warmBoth(ctx, id) {
  const reps = ctx.cl.active();
  for (let attempt = 0; attempt < 2; attempt++) {
    await Promise.all(reps.map((r) => readRetry(ctx, r, id)));
    const sts = await Promise.all(reps.map((r) => ctx.cl.state(r, id)));
    if (sts.every((s) => s?.l1?.present === true)) return true;
  }
  return false;
}

export const E15 = {
  ...common, id: "E15", key: "relay-vs-cdc", title: "Polling relay versus CDC", dashboard: "cachecdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-cdc"], maxRunningMs: 1_800_000,
  pipelines: ["both-modes"], highlight: ["postgres", "wal", "debezium", "kafka", "consumer", "redis", "caffeine"],
  faults: [{ component: "activity-service", action: "recreate both replicas with another cache invalidation mode (OUTBOX_RELAY / CDC), restored to CDC at the end", mechanism: "the stack's own `docker compose up -d --no-deps --scale activity-service=2 activity-service` with ACTIVITY_READ_CACHE_INVALIDATION_MODE changed (the Compose config hash of mode CDC equals the running one); never kafka, postgres, redis or any other service" }],
  summary: "The same metadata updates, on the same synthetic events, replicas, limits and method, are measured first with the polling relay (OUTBOX_RELAY) and then with Debezium CDC, alternating blocks (relay, CDC, relay, CDC). Commit-to-fence and commit-to-L1 latency are compared with a bootstrap interval and a rank test, database polling activity, CPU and memory are reported, and the stack is returned to CDC. If the difference is not statistically meaningful the verdict is INCONCLUSIVE.",
  architecture: "Two ways to carry a committed change to the caches. OUTBOX_RELAY: a trigger writes cache_invalidation_outbox in the same transaction; each replica's relay polls it every relay.delay-ms (200 ms), raises the Redis fence, invalidates its L1 and publishes on Pub/Sub. CDC: Debezium reads the WAL of group_events and publishes to Kafka; one member of the cache-invalidation group raises the fence and publishes (the polling relay is off and only trims the table). The experiment commits the same kind of change through the lab touch endpoint (one autocommit UPDATE of a synthetic event, alternating the replica that issues it), then polls both replicas' lab state until the Redis fence and both L1 caches show the revision. Blocks alternate so a drift of the machine does not decide the comparison; every block starts after the pipeline is verified (relay: outbox drained; CDC: consumer lag zero). Database load is read from PostgreSQL's own statistics (scans of cache_invalidation_outbox, committed transactions), CPU and memory from docker stats.",
  concepts: ["polling versus change data capture", "invalidation latency", "database polling load", "statistical significance", "mode switch with restore"],
  params: [num("updates", "Measured updates per block", 150, 30, 300, { unit: "updates", presets: [60, 120, 200] }), num("rounds", "Relay/CDC pairs", 3, 1, 3, { unit: "pairs" }), num("gapMs", "Pause after each update", 150, 0, 2000, { unit: "ms", step: 10 }), num("jitterMs", "Random extra pause (uniform, seeded)", 400, 0, 1000, { unit: "ms", step: 10 }), num("pool", "Synthetic events updated in turn", 6, 2, 12, { unit: "events" })],
  presetSets: [{ label: "3 pairs of 150", params: { updates: 150, rounds: 3, gapMs: 150, jitterMs: 400, pool: 6 } }, { label: "quick: 1 pair of 40", params: { updates: 40, rounds: 1, gapMs: 100, jitterMs: 400, pool: 4 } }],
  invariants: meta([
    ["MODES_EFFECTIVE", "Each block really ran in its mode", "relay blocks: relay processed >= updates and no CDC consumer; CDC blocks: CDC processed >= updates"],
    ["ALL_UPDATES_CONVERGED", "Every measured update reached the fence and both L1 caches in both modes", "no timeout (20 s bound), no warm-up failure"],
    ["SAME_METHOD", "Both modes used the same data set, update count, replicas and method", "equal measured updates per block, same events and replicas"],
    ["POLLING_STATEMENTS_MEASURED", "Database statements against the invalidation outbox were measured in every block", "pg_stat counters read before and after every block"],
    ["LATENCY_DIFFERENCE_RESOLVED", "The latency difference between the modes is statistically meaningful", "bootstrap 95 % interval of the median difference excludes 0, Mann-Whitney p < 0.01, same sign in every pair (otherwise INCONCLUSIVE, never assumed)"],
    ["MODE_RESTORED", "The stack is back in mode CDC with both replicas healthy", "both replicas report CDC, consumer running, group with members"],
  ]),
  sourceFiles: [FILES.cdcConsumer, "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/readcache/CacheInvalidationRelay.java", "Project/Backend/activity-service/src/main/resources/db/migration/V4__event_revision_and_cache_outbox.sql", FILES.labController, "deploy/event-driven/docker-compose.events.yml"],
  tests: [TESTS.cdc, "perf-lab/server/test/events-final.test.js"],
  limitations: [...EVENT_LIMITATIONS,
    "A fixed pause between updates phase-locks the updates to the relay's 200 ms cycle (a first run, recorded as superseded, showed two clusters of latencies for that reason): the pause is therefore randomised with a seeded generator, which makes the arrival time within the relay cycle uniform.",
    "Single machine, containers share one Docker VM and a CPU that other work on the laptop also uses: absolute latencies characterise this machine; only the relative comparison under the same conditions is meant. Alternating blocks reduce, not remove, drift.",
    "Latency is the first moment the lab OBSERVED the fence and each L1 (HTTP polls of the lab state endpoint every ~10 ms plus one round trip), minus the statement clock of the UPDATE; a lower bound of the commit, corrected by the measured clock offset (re-measured at the start and end of every block). The same method and the same polling cost apply to both modes, so its bias cancels in the difference but not in the absolute values.",
    "Mode switching recreates the two activity-service replicas (containers are replaced; their JVM caches start empty, so every block starts with a verified pipeline and ten discarded warm-up updates). The Kafka consumer does not exist in relay mode: CDC records produced meanwhile are consumed after switching back (the block starts only when the consumer lag is zero again).",
    "pg_stat_statements is not installed, so 'polling statements' are PostgreSQL's table and database counters (sequential + index scans of cache_invalidation_outbox, committed transactions of activity_db) read before and after each block; other sessions (exporters, Debezium heartbeat, the lab's own touches) add a background that is identical in both modes and is reported from the CDC blocks.",
    "docker stats CPU is a sample of the container's share of the Docker VM, taken every ~12 s; with the host contended it is indicative, not a precise cost.",
    "Recovery behaviour of the two modes (Redis outage, restart) is not measured here: E08 and E17 cover the CDC pipeline's outages; the relay's own recovery was shown by the cache experiments (C07, C08).",
    "The relay interval (relay.delay-ms) is the default 200 ms; it is recorded from the configuration of the running replicas.",
  ],
  async prepare(ctx) {
    const x = ctx.ed.e15 = { blocks: [], samples: [], hostSamples: [], switches: [], pool: [], startMode: null, restored: null };
    x.modeSwitch = makeModeSwitch(ctx.cfg); x.hostStats = makeHostStats(ctx.cfg);
    if (!x.modeSwitch.available()) throw new Blocked("the Compose env files (.env.demo, .env.perf, .env.events) are missing: E15 cannot switch the invalidation mode safely.");
    const modes = await Promise.all(ctx.cl.active().map((r) => cdcState(ctx.cfg, r)));
    x.startMode = modes.every((m) => m?.invalidationMode === CDC) ? CDC : "other";
    // Whatever happens, leave the stack in mode CDC with both replicas healthy.
    ctx.onCleanup(async () => {
      const cur = await Promise.all(ctx.cl.replicas.map((r) => cdcState(ctx.cfg, r)));
      if (cur.every((m) => m?.invalidationMode === CDC)) { x.restored = { switched: false }; return; }
      ctx.log("warn", "restoring mode CDC");
      const sw = await x.modeSwitch.switchTo(CDC);
      x.restored = { switched: true, ok: sw.ok, ms: sw.ms };
      if (!sw.ok) ctx.gap(`restoring mode CDC failed: ${sw.tail}`);
      else { const ready = await awaitMode(ctx, x, CDC, { quiet: true }); if (!ready.ok) ctx.gap(`mode CDC was restored but the pipeline is not verified: ${ready.reason}`); }
    });
    ctx.ed.clock = await measureClockOffset(ctx.cfg, ctx.cl.replicas[0]);
    for (let i = 0; i < ctx.params.pool; i++) x.pool.push(await ctx.edEvent(`E15 event ${i + 1}`, 50));
    ctx.tl(`${x.pool.length} synthetic events created in mode CDC; relay interval ${x.relayDelayNote = "relay.delay-ms 200 (default; not overridden in the replicas' environment)"}`);
  },
  async warmup(ctx) { for (const ev of ctx.ed.e15.pool) await warmBoth(ctx, ev.id); },
  async run(ctx) {
    const x = ctx.ed.e15, p = ctx.params, rec = ctx.ed.rec;
    const order = Array.from({ length: p.rounds }, () => [RELAY, CDC]).flat();
    x.order = order;
    for (let b = 0; b < order.length && !ctx.stopped; b++) {
      const mode = order[b];
      ctx.progress("RUNNING", b, order.length, `Block ${b + 1}/${order.length}: switching to ${mode}`);
      const blk = { index: b + 1, round: Math.floor(b / 2) + 1, mode, load: {}, samples: [], host: [] };
      x.blocks.push(blk);
      blk.load.beforeSwitch = r2(osLoad());
      const sw = await x.modeSwitch.switchTo(mode, { signal: ctx.signal });
      x.switches.push({ to: mode, ok: sw.ok, ms: sw.ms, tail: sw.ok ? null : sw.tail });
      rec.faultInjection.push({ component: "activity-service", action: `recreate both replicas in mode ${mode}`, at: new Date().toISOString(), mechanism: "docker compose up -d --no-deps --scale activity-service=2 activity-service (env ACTIVITY_READ_CACHE_INVALIDATION_MODE)", recoveredAt: sw.ok ? new Date().toISOString() : null });
      if (!sw.ok) { ctx.gap(`switching to ${mode} failed: ${sw.tail}`); blk.failed = "switch"; break; }
      const ready = await awaitMode(ctx, x, mode);
      blk.readyMs = ready.ms; blk.readyReason = ready.reason ?? null;
      if (!ready.ok) { ctx.gap(`block ${b + 1} (${mode}): the pipeline was not verified: ${ready.reason}`); blk.failed = "pipeline"; break; }
      ctx.tl(`block ${b + 1}: mode ${mode} verified (${sw.ms} ms to recreate, ${ready.ms} ms to verify)`);
      await runBlock(ctx, x, blk);
      if (blk.failed) break;
    }
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e15, p = ctx.params, rec = ctx.ed.rec;
    const blocks = x.blocks.filter((b) => b.measured);
    const by = (mode) => blocks.filter((b) => b.mode === mode);
    const pooled = (mode, key) => by(mode).flatMap((b) => b.samples.filter((s) => s.converged && !s.cold && !s.warm).map((s) => s[key]));
    const metrics = [["fenceMs", "commit to fence"], ["otherMs", "commit to L1 of the other replica"], ["originMs", "commit to L1 of the replica that issued the update"], ["bothMs", "commit to fence and both L1 caches"]];
    const cmp = {};
    for (const [k] of metrics) {
      const pairs = [];
      for (let r = 1; r <= p.rounds; r++) {
        const a = blocks.find((b) => b.mode === RELAY && b.round === r), c = blocks.find((b) => b.mode === CDC && b.round === r);
        if (a && c) pairs.push(median(c.samples.filter((s) => s.converged && !s.cold && !s.warm).map((s) => s[k])) - median(a.samples.filter((s) => s.converged && !s.cold && !s.warm).map((s) => s[k])));
      }
      cmp[k] = { ...compareSamples(pooled(RELAY, k), pooled(CDC, k)), pairDiffs: pairs.map(r1), signsAgree: signsAgree(pairs), relay: lat(pooled(RELAY, k)), cdc: lat(pooled(CDC, k)) };
    }
    x.cmp = cmp;
    const headline = ["fenceMs", "otherMs"];
    const allResolved = headline.every((k) => cmp[k].resolved && cmp[k].signsAgree) && headline.every((k) => cmp[k].direction === cmp[headline[0]].direction);
    // Database polling and resource figures per mode.
    const per = (mode) => {
      const bs = by(mode);
      const sum = (f) => { const v = bs.map(f).filter((n) => n !== null); return v.length === bs.length && v.length ? v.reduce((a, c) => a + c, 0) : null; };
      const secs = sum((b) => b.stat?.windowSec ?? null);
      const rate = (f) => { const d = sum(f); return d !== null && secs ? r2(d / secs) : null; };
      const hostAll = bs.flatMap((b) => b.host);
      return {
        blocks: bs.length, updates: bs.reduce((a, b) => a + b.samples.filter((s) => !s.warm).length, 0), windowSec: secs === null ? null : r1(secs),
        outboxScansPerSec: rate((b) => b.stat?.scans ?? null), outboxTuplesDeletedPerSec: rate((b) => b.stat?.tupDel ?? null), outboxTuplesUpdatedPerSec: rate((b) => b.stat?.tupUpd ?? null),
        xactCommitPerSec: rate((b) => b.stat?.xactCommit ?? null), tupReturnedPerSec: rate((b) => b.stat?.tupReturned ?? null),
        containers: summariseStats(hostAll), loadMean: r2(mean(bs.map((b) => b.load.during).filter((v) => v !== undefined))),
        appRelayProcessed: bs.reduce((a, b) => a + (b.meters?.relay ?? 0), 0), appCdcProcessed: bs.reduce((a, b) => a + (b.meters?.cdc ?? 0), 0), appLagMeanMs: r1(mean(bs.map((b) => b.meters?.lagMeanMs).filter((v) => v !== null && v !== undefined))),
      };
    };
    x.per = { [RELAY]: per(RELAY), [CDC]: per(CDC) };
    const fmtL = (l) => (l ? `p50 ${l.p50} / p95 ${l.p95} / p99 ${l.p99} / max ${l.max} ms (n ${l.n})` : "not measured");
    // Result record.
    rec.comparison = {
      title: "Polling relay versus CDC (same data set, replicas and method; blocks alternate)",
      variants: [RELAY, CDC].map((mode) => ({ name: mode, unsafeBaseline: false, metrics: flattenMetrics({
        measuredUpdates: x.per[mode].updates, blocks: x.per[mode].blocks,
        commitToFenceMs: cmp.fenceMs[mode === RELAY ? "relay" : "cdc"], commitToOtherL1Ms: cmp.otherMs[mode === RELAY ? "relay" : "cdc"], commitToIssuingL1Ms: cmp.originMs[mode === RELAY ? "relay" : "cdc"], commitToAllMs: cmp.bothMs[mode === RELAY ? "relay" : "cdc"],
        outboxTableScansPerSec: x.per[mode].outboxScansPerSec, committedTransactionsPerSec: x.per[mode].xactCommitPerSec, outboxTuplesDeletedPerSec: x.per[mode].outboxTuplesDeletedPerSec, outboxTuplesUpdatedPerSec: x.per[mode].outboxTuplesUpdatedPerSec,
        meanContainerCpuPercent: Object.fromEntries(Object.entries(x.per[mode].containers).map(([n, v]) => [n.replace(/^.*?-(activity-service|kafka-connect|kafka|postgres|redis|notification-service)-(\d+)$/, "$1-$2"), v.cpuMean])),
        meanContainerMemMiB: Object.fromEntries(Object.entries(x.per[mode].containers).map(([n, v]) => [n.replace(/^.*?-(activity-service|kafka-connect|kafka|postgres|redis|notification-service)-(\d+)$/, "$1-$2"), v.memMeanMiB])),
      }) })),
      statistics: cmp,
      verdictNote: allResolved ? `Resolved: CDC minus relay, median commit-to-fence ${cmp.fenceMs.diffMedian} ms (95 % CI ${cmp.fenceMs.ciLo}..${cmp.fenceMs.ciHi}, p ${cmp.fenceMs.pValue}) and commit-to-other-L1 ${cmp.otherMs.diffMedian} ms (CI ${cmp.otherMs.ciLo}..${cmp.otherMs.ciHi}, p ${cmp.otherMs.pValue}).` : `Not statistically meaningful on both headline metrics: ${headline.map((k) => `${k}: ${cmp[k].reason ?? (cmp[k].signsAgree ? "resolved" : "the sign of the per-pair median difference changed between pairs")}`).join("; ")}.`,
    };
    rec.latencyMs.commitToFence = cmp.fenceMs.cdc; rec.latencyMs.endToEnd = cmp.bothMs.cdc;
    rec.latencyMs.semantics = `Both modes, same method: the lab polls both replicas' state every ~10 ms; commit-to-fence = first observation of the Redis fence at the revision minus the UPDATE's statement clock; commit-to-other-L1 = first observation of the L1 of the replica that did NOT issue the update showing that revision invalidated (entry absent or at least that revision); endToEnd = fence and both L1 caches. Clock offset lab host to activity JVM re-measured at the start and end of each block (${x.blocks.filter((b) => b.clockStart).map((b) => `${b.clockStart.offsetMs}/${b.clockEnd?.offsetMs ?? "?"} ms`).join(", ") || "not measured"}). Fields commitToFence and endToEnd hold the CDC figures; the relay figures are in comparison.variants[].`;
    rec.kpis.expectedLogicalEvents = p.updates * p.rounds * 2; rec.kpis.fenceAdvancements = x.blocks.reduce((a, b) => a + b.samples.filter((s) => !s.warm && s.converged).length, 0); rec.kpis.cdcCapturedEvents = x.per[CDC].appCdcProcessed || null;
    rec.series.push({ name: "commitToFenceMs.relay", unit: "ms", points: by(RELAY).flatMap((b) => b.samples.filter((s) => !s.warm && s.converged).map((s) => [iso(s.commitServerMs - (ctx.ed.clock?.offsetMs ?? 0)), s.fenceMs])), source: "lab polling of the Redis fence" });
    rec.series.push({ name: "commitToFenceMs.cdc", unit: "ms", points: by(CDC).flatMap((b) => b.samples.filter((s) => !s.warm && s.converged).map((s) => [iso(s.commitServerMs - (ctx.ed.clock?.offsetMs ?? 0)), s.fenceMs])), source: "lab polling of the Redis fence" });
    for (const mode of [RELAY, CDC]) {
      const s = by(mode).flatMap((b) => b.samples.filter((q) => !q.warm && q.converged))[0];
      if (s) rec.trace.push({ label: `${mode} update`, eventId: s.eventId, notes: `block ${s.block}, revision ${s.revision}, issued on ${s.origin}`, stages: [stage("business_tx_commit", s.commitServerMs, "PostgreSQL clock_timestamp() of the UPDATE"), stage("fence_advanced", s.commitServerMs + s.fenceMs, "Redis fence poll, server-clock corrected"), stage("l1_invalidated", s.commitServerMs + s.originMs, "lab state poll, replica that issued the update", "", { replica: s.origin }), stage("l1_invalidated", s.commitServerMs + s.otherMs, "lab state poll, the other replica", "", { replica: s.other })] });
    }
    for (const sw of x.switches) rec.notes.push(`mode switch to ${sw.to}: ${sw.ok ? "ok" : "FAILED"}, ${Math.round(sw.ms / 1000)} s`);
    rec.notes.push(`Mode order: ${x.order?.join(" -> ")}; ${p.updates} measured updates per block (plus 10 discarded warm-up updates), pause ${p.gapMs} ms plus a seeded random 0 to ${p.jitterMs} ms (so the updates do not phase-lock to the relay's 200 ms cycle or the connector's 100 ms poll), ${p.pool} synthetic events in turn, the update alternates between the two replicas.`);
    rec.notes.push(`Relay: ${x.relayDelayNote}.`);
    for (const b of x.blocks) rec.notes.push(`block ${b.index} ${b.mode}: ${b.measured ? `${b.samples.filter((s) => !s.warm).length} updates, host load ${b.load.start}..${b.load.end}, window ${b.stat?.windowSec ?? "?"} s, outbox scans ${b.stat?.scans ?? "?"}, commits ${b.stat?.xactCommit ?? "?"}` : `NOT measured (${b.failed ?? "stopped"})`}`);
    if (x.restored?.switched) rec.notes.push(`The run ended outside CDC and the cleanup restored it (${x.restored.ok ? "ok" : "FAILED"}, ${Math.round((x.restored.ms ?? 0) / 1000)} s).`);
    eov(ctx, "LATENCY_COMMIT_TO_FENCE", "no assumption about which mode is faster", `relay ${fmtL(cmp.fenceMs.relay)}; CDC ${fmtL(cmp.fenceMs.cdc)}; median difference (CDC - relay) ${cmp.fenceMs.diffMedian} ms, 95 % CI [${cmp.fenceMs.ciLo}, ${cmp.fenceMs.ciHi}], Mann-Whitney p ${cmp.fenceMs.pValue}, Hodges-Lehmann ${cmp.fenceMs.hodgesLehmann} ms, pair differences ${JSON.stringify(cmp.fenceMs.pairDiffs)}`);
    eov(ctx, "LATENCY_COMMIT_TO_OTHER_L1", "no assumption about which mode is faster", `relay ${fmtL(cmp.otherMs.relay)}; CDC ${fmtL(cmp.otherMs.cdc)}; median difference ${cmp.otherMs.diffMedian} ms, 95 % CI [${cmp.otherMs.ciLo}, ${cmp.otherMs.ciHi}], p ${cmp.otherMs.pValue}, pair differences ${JSON.stringify(cmp.otherMs.pairDiffs)}`);
    eov(ctx, "LATENCY_COMMIT_TO_ALL", "fence and both L1 caches", `relay ${fmtL(cmp.bothMs.relay)}; CDC ${fmtL(cmp.bothMs.cdc)}; median difference ${cmp.bothMs.diffMedian} ms, CI [${cmp.bothMs.ciLo}, ${cmp.bothMs.ciHi}], p ${cmp.bothMs.pValue}`);
    eov(ctx, "DATABASE_POLLING", "polling statements against the invalidation outbox", `relay ${x.per[RELAY].outboxScansPerSec ?? "n/a"} table scans/s and ${x.per[RELAY].xactCommitPerSec ?? "n/a"} commits/s over ${x.per[RELAY].windowSec ?? "n/a"} s; CDC ${x.per[CDC].outboxScansPerSec ?? "n/a"} scans/s and ${x.per[CDC].xactCommitPerSec ?? "n/a"} commits/s over ${x.per[CDC].windowSec ?? "n/a"} s`);
    for (const mode of [RELAY, CDC]) eov(ctx, `RESOURCES_${mode}`, "CPU % of the Docker VM (mean of docker stats samples) and memory", Object.entries(x.per[mode].containers).map(([n, v]) => `${n.replace(/^outdoor-demo-/, "")} cpu ${v.cpuMean}% (max ${v.cpuMax}%), mem ${v.memMeanMiB} MiB, n ${v.n}`).join("; ") || "not measured");
    ctx.ed.summary = `${x.blocks.filter((b) => b.measured).length}/${x.order?.length ?? "?"} blocks; commit-to-fence p50 relay ${cmp.fenceMs.relay?.p50 ?? "n/a"} ms vs CDC ${cmp.fenceMs.cdc?.p50 ?? "n/a"} ms (diff ${cmp.fenceMs.diffMedian ?? "n/a"} ms, CI ${cmp.fenceMs.ciLo ?? "?"}..${cmp.fenceMs.ciHi ?? "?"}); ${allResolved ? "difference resolved" : "difference NOT resolved"}; outbox scans/s relay ${x.per[RELAY].outboxScansPerSec ?? "n/a"} vs CDC ${x.per[CDC].outboxScansPerSec ?? "n/a"}`;

    const measuredAll = x.blocks.length === x.order?.length && blocks.length === x.order?.length;
    const allSamples = blocks.flatMap((b) => b.samples.filter((s) => !s.warm));
    const counts = by(RELAY).concat(by(CDC)).map((b) => b.samples.filter((s) => !s.warm).length);
    // Final state of the stack.
    const final = await Promise.all(ctx.cl.replicas.map((r) => cdcState(ctx.cfg, r)));
    const finalOk = final.every((m) => m?.invalidationMode === CDC && m?.consumerPresent === true);
    const streaming = await ensureStreaming(ctx, ["cache-cdc"], { rounds: 2, pauseMs: 4000, signal: ctx.signal });
    recordComponent(rec, "debezium", streaming.ok ? "running" : "degraded", "Connect REST + pg_replication_slots at the end of E15");
    const modesOk = blocks.length > 0 && blocks.every((b) => b.mode === RELAY ? (b.meters?.relay ?? 0) >= b.samples.filter((s) => !s.warm).length && b.consumerAbsent === true : (b.meters?.cdc ?? 0) >= b.samples.filter((s) => !s.warm).length && b.consumerPresent === true);
    const polling = blocks.length > 0 && blocks.every((b) => b.stat && Number.isFinite(b.stat.scans) && Number.isFinite(b.stat.xactCommit));
    return [
      I("MODES_EFFECTIVE", "Each block really ran in its mode", "relay blocks: relay processed >= updates and no CDC consumer; CDC blocks: CDC processed >= updates", blocks.map((b) => `block ${b.index} ${b.mode}: relay ${b.meters?.relay ?? "?"}, cdc ${b.meters?.cdc ?? "?"}, pubsub ${b.meters?.pubsub ?? "?"}, consumer ${b.consumerPresent ? "present" : "absent"}`).join("; "), verdict(modesOk, !measuredAll), SRC.counters),
      I("ALL_UPDATES_CONVERGED", "Every measured update reached the fence and both L1 caches in both modes", "no timeout, no warm-up failure", `${allSamples.filter((s) => s.converged).length}/${allSamples.length} converged, ${allSamples.filter((s) => s.cold).length} with a cold L1 at the commit`, verdict(allSamples.length > 0 && allSamples.every((s) => s.converged && !s.cold), !measuredAll), SRC.state),
      I("SAME_METHOD", "Both modes used the same data set, update count, replicas and method", `${p.updates} measured updates in every block, ${p.pool} events, 2 replicas`, `updates per block ${counts.join(", ")}; events ${x.pool.length}; replicas ${ctx.cl.replicas.length}`, verdict(counts.length > 0 && counts.every((c) => c === p.updates), !measuredAll), "lab configuration"),
      I("POLLING_STATEMENTS_MEASURED", "Database statements against the invalidation outbox were measured in every block", "pg_stat counters read before and after every block", blocks.map((b) => `block ${b.index} ${b.mode}: scans ${b.stat?.scans ?? "n/a"}, commits ${b.stat?.xactCommit ?? "n/a"} in ${b.stat?.windowSec ?? "n/a"} s`).join("; "), verdict(polling, blocks.length === 0), SRC.pg),
      I("LATENCY_DIFFERENCE_RESOLVED", "The latency difference between the modes is statistically meaningful", "bootstrap 95 % interval of the median difference excludes 0, Mann-Whitney p < 0.01, same sign in every pair", rec.comparison.verdictNote, !measuredAll ? "INCONCLUSIVE" : allResolved ? "PASS" : "INCONCLUSIVE", "lab statistics over the pooled samples of both modes"),
      I("MODE_RESTORED", "The stack is back in mode CDC with both replicas healthy", "both replicas CDC with a consumer, group with members, connector slots active", `replicas: ${final.map((m, i) => `replica-${i + 1} ${m?.invalidationMode ?? "no answer"}${m?.consumerPresent ? "+consumer" : ""}`).join(", ")}; streaming ${streaming.ok ? "yes" : describeProblems(streaming.problems)}`, verdict(finalOk && streaming.ok), `${SRC.counters}; ${SRC.connect}`),
    ];
  },
};

const osLoad = () => os.loadavg()[0];

/** Verifies the pipeline of the new mode before a block (both replicas in the mode, relay queue drained or consumer lag zero). */
export async function awaitMode(ctx, x, mode, { quiet = false, timeoutMs = 300_000 } = {}) {
  const t0 = Date.now();
  const left = () => Math.max(5000, timeoutMs - (Date.now() - t0));
  const reps = ctx.cl.replicas;
  const up = await until(async () => { const st = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r))); return st.every((s) => s?.invalidationMode === mode) ? st : null; }, { timeoutMs: left(), everyMs: 2000, signal: ctx.signal });
  if (!up) return { ok: false, ms: Date.now() - t0, reason: `the replicas did not report mode ${mode} within ${Math.round(timeoutMs / 1000)} s` };
  try { await ctx.cl.init(2); } catch (err) { return { ok: false, ms: Date.now() - t0, reason: `the replicas' lab endpoints did not answer: ${err.reason ?? err.message}` }; }
  for (const r of ctx.cl.replicas) { try { r.client.destroy(); } catch { /* old sockets */ } r.client = makeClient(r.url, { maxSockets: 700 }); }
  if (mode === CDC) {
    const st = await ensureStreaming(ctx, ["cache-cdc"], { rounds: 24, pauseMs: 5000, signal: ctx.signal });
    if (!st.ok) return { ok: false, ms: Date.now() - t0, reason: `the CDC pipeline is not streaming: ${describeProblems(st.problems)}` };
    // The Kafka exporter answers in milliseconds; the CLI needs a JVM start (tens of seconds on a loaded host). Exporter first, CLI only when it has no series.
    const lag = await until(async () => {
      const v = ctx.ed.prom.scalar(await ctx.ed.prom.instant("groupLagSum", "cache-invalidation"));
      if (v !== null) return v === 0 ? true : null;
      try { const d = await ctx.ed.kafka.describeGroup("cache-invalidation"); return groupLag(d.rows, "otc.public.group_events").total === 0 ? true : null; } catch { return null; }
    }, { timeoutMs: left(), everyMs: 4000, signal: ctx.signal });
    if (!lag) return { ok: false, ms: Date.now() - t0, reason: "the cache-invalidation consumer lag did not return to 0" };
  } else {
    const q = await until(async () => { const r = await ctx.ed.pgx.cacheOutboxUnpublished(); return r.unpublished === 0 ? r : null; }, { timeoutMs: left(), everyMs: 2000, signal: ctx.signal });
    if (!q) return { ok: false, ms: Date.now() - t0, reason: "the relay did not drain the unpublished invalidation rows" };
  }
  if (!quiet) ctx.log("info", `mode ${mode} verified after ${Math.round((Date.now() - t0) / 1000)} s`);
  return { ok: true, ms: Date.now() - t0 };
}

async function scrapeMeters(r) {
  try { const res = await fetch(`${r.url}/actuator/prometheus`, { signal: AbortSignal.timeout(5000) }); return res.ok ? invalidationMeters(parseProm(await res.text())) : null; } catch { return null; }
}

async function runBlock(ctx, x, blk) {
  const p = ctx.params, pgx = ctx.ed.pgx, reps = ctx.cl.active();
  const WARMUPS = 10;
  blk.consumerPresent = (await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)))).every((s) => s?.consumerPresent === true);
  blk.consumerAbsent = (await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)))).every((s) => s?.consumerPresent === false);
  blk.clockStart = await measureClockOffset(ctx.cfg, reps[0]); ctx.ed.clock = blk.clockStart ?? ctx.ed.clock;
  for (const ev of x.pool) await warmBoth(ctx, ev.id);
  let sampling = null; let hostBusy = false;
  const sampleHost = async () => { if (hostBusy) return; hostBusy = true; try { const s = await x.hostStats.sample(); if (s) blk.host.push(s); } finally { hostBusy = false; } };
  // warm-up updates (discarded): the JIT and the pools of the new JVMs
  const rng = mulberry32(blk.index * 7919 + 17);   // seeded: the pauses are random (they decorrelate the updates from the 200 ms relay and 100 ms connector cycles) and repeatable
  const pause = () => sleep(p.gapMs + Math.floor(rng() * (p.jitterMs + 1)), ctx.signal);
  for (let i = 0; i < WARMUPS && !ctx.stopped; i++) await oneUpdate(ctx, x, blk, i, true);
  await sleep(4000, ctx.signal);   // let PostgreSQL's statistics of the warm-up settle
  blk.stat0 = { table: await pgx.cacheOutboxTable(), db: await pgx.dbStats() };
  blk.meters0 = await Promise.all(reps.map(scrapeMeters));
  blk.load.start = r2(osLoad());
  sampling = setInterval(sampleHost, 12_000); sampleHost();
  const loads = [];
  const t0 = Date.now();
  for (let i = 0; i < p.updates && !ctx.stopped; i++) {
    ctx.progress("RUNNING", i, p.updates, `Block ${blk.index}/${x.order.length} (${blk.mode}): update ${i + 1}/${p.updates}`);
    await oneUpdate(ctx, x, blk, WARMUPS + i, false);
    if (i % 20 === 19) loads.push(osLoad());
    if (p.gapMs || p.jitterMs) await pause();
  }
  clearInterval(sampling);
  blk.durationMs = Date.now() - t0;
  blk.load.end = r2(osLoad()); blk.load.during = r2(mean(loads));
  await sleep(4000, ctx.signal);
  blk.stat1 = { table: await pgx.cacheOutboxTable(), db: await pgx.dbStats() };
  blk.meters1 = await Promise.all(reps.map(scrapeMeters));
  blk.clockEnd = await measureClockOffset(ctx.cfg, reps[0]);
  if (blk.clockStart && blk.clockEnd && Math.abs(blk.clockEnd.offsetMs - blk.clockStart.offsetMs) > 25) ctx.gap(`block ${blk.index}: the clock offset moved from ${blk.clockStart.offsetMs} to ${blk.clockEnd.offsetMs} ms during the block`);
  const a = blk.stat0, b = blk.stat1;
  if (a.table && b.table && a.db && b.db) {
    const windowSec = (b.db.dbClockMs - a.db.dbClockMs) / 1000;
    blk.stat = { windowSec: r1(windowSec), scans: b.table.scans - a.table.scans, seqScan: b.table.seqScan - a.table.seqScan, idxScan: b.table.idxScan - a.table.idxScan, tupIns: b.table.tupIns - a.table.tupIns, tupUpd: b.table.tupUpd - a.table.tupUpd, tupDel: b.table.tupDel - a.table.tupDel, xactCommit: b.db.xactCommit - a.db.xactCommit, xactRollback: b.db.xactRollback - a.db.xactRollback, tupReturned: b.db.tupReturned - a.db.tupReturned };
  } else ctx.gap(`block ${blk.index}: the PostgreSQL statistics could not be read`);
  const d = blk.meters0.map((m0, i) => meterDelta(m0, blk.meters1[i])).filter(Boolean);
  blk.meters = { relay: d.reduce((s, m) => s + (m.bySource.relay ?? 0), 0), cdc: d.reduce((s, m) => s + (m.bySource.cdc ?? 0), 0), pubsub: d.reduce((s, m) => s + (m.bySource.pubsub ?? 0), 0), lagMeanMs: r1(mean(d.map((m) => m.lagMeanMs).filter((v) => v !== null))) };
  blk.measured = true;
  ctx.tl(`block ${blk.index} (${blk.mode}) done: ${blk.samples.filter((s) => !s.warm).length} updates in ${Math.round(blk.durationMs / 1000)} s; ${blk.stat ? `${blk.stat.scans} outbox scans and ${blk.stat.xactCommit} commits in ${blk.stat.windowSec} s` : "statistics not read"}`);
}

async function oneUpdate(ctx, x, blk, n, warm) {
  const reps = ctx.cl.active();
  const ev = x.pool[n % x.pool.length];
  const origin = reps[n % 2], other = reps[(n + 1) % 2];
  const cold = !(await warmBoth(ctx, ev.id));
  const t = await touch(ctx, origin, ev.id);
  const s = { block: blk.index, mode: blk.mode, round: blk.round, n, warm, eventId: ev.id, origin: origin.name, other: other.name, cold, converged: false };
  if (!t.ok) { s.error = `touch HTTP ${t.status}`; blk.samples.push(s); return s; }
  const conv = await observeConvergence(ctx, ev.id, t.revision, { timeoutMs: 20_000, everyMs: 10 });
  s.revision = t.revision; s.commitServerMs = t.statementClockMs; s.converged = conv.converged;
  if (conv.converged) {
    s.fenceMs = conv.fenceAt - t.statementClockMs; s.originMs = conv.l1At[origin.name] - t.statementClockMs; s.otherMs = conv.l1At[other.name] - t.statementClockMs;
    s.bothMs = Math.max(conv.fenceAt, conv.l1At[origin.name], conv.l1At[other.name]) - t.statementClockMs;
  }
  blk.samples.push(s);
  return s;
}
