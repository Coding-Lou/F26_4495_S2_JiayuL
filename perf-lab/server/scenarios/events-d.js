// E08 (Debezium outage and WAL recovery), E12 (retry and dead-letter), E13 (schema compatibility).
import { num } from "../lib/params.js";
import { stage, until, iso, fenceOf } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { SLOTS } from "../lib/events/pgx.js";
import { partitionFor } from "../lib/events/kafka.js";
import { recordComponent } from "../lib/events/preflight.js";
import { envelope, additiveV2, without, toRecord, REQUIRED_FIELDS } from "../lib/events/envelope.js";
import { faultEntry, restoreStack, waitConnectorsRunning, awaitStreaming, walUnsafe, walReleased, groupLag, dltView, idForPartition, delta, MIB, SAFE_WAL_BYTES } from "../lib/events/fault.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence, cdcRecordsFor, afterRevision, CDC_TOPIC, REG_TOPIC } from "./events-common.js";

const common = { kind: "events", group: "events" };
const DLT_TOPIC = "events.Registration.DLT";
const sel = (name, label, def, options) => ({ name, label, type: "select", default: def, options });
const HARD_DEADLINE_MS = 560_000;
const ALERT = "KafkaConnectorDown";

// ------------------------------------------------------------------------------------------------ E08
/** The schema state word of one Connect REST observation: { reachable } (Connect stopped) or { connector: "STATE/TASKSTATES" }. Pure; tested. */
export function connectorStateOf(states) {
  if (Object.hasOwn(states, "reachable")) return states.reachable ? "running" : "stopped";
  const v = Object.values(states).map(String);
  if (v.some((s) => /PAUSED/.test(s))) return "paused";
  if (v.length && v.every((s) => /^RUNNING\/RUNNING(,RUNNING)*$/.test(s))) return "running";
  return v.some((s) => /no answer/.test(s)) ? "unknown" : "degraded";
}
export const E08 = {
  ...common, id: "E08", key: "debezium-outage-wal", title: "Debezium outage and WAL recovery", dashboard: "cdc", needs: ["kafka", "connect", "notif", "replicas2", "cdc"], streaming: ["cache-cdc", "outbox-cdc", "notif-consumer"],
  pipelines: ["cdc-cache", "domain-outbox"], highlight: ["postgres", "wal", "debezium", "kafka", "consumer", "inbox", "redis", "caffeine"],
  faults: [{ component: "debezium", action: "pause the connector(s) through Connect REST, or stop the kafka-connect container, for a bounded time", mechanism: "Connect REST pause / resume (allowlisted connectors) or the allowlisted docker stop / start of kafka-connect" }],
  summary: "The Debezium connector(s) are paused (or Kafka Connect is stopped) for about a minute while N changes commit in PostgreSQL. The replication slot lag and the retained WAL must grow, the downstream (Kafka, the inbox, the Redis fence) must see nothing during the outage, the KafkaConnectorDown alert must fire, and after the restart everything converges with no logical event lost and the WAL released.",
  architecture: "Debezium reads the committed changes from the WAL through a logical replication slot and confirms the position it has safely produced to Kafka. While the connector is down, PostgreSQL keeps every WAL segment the slot still needs (retained WAL grows; max_slot_wal_keep_size = 2 GB is the safety cap beyond which a slot is invalidated and its position lost, so the lab aborts the outage at 256 MB). Application transactions are unaffected: registration commits its outbox row and metadata updates commit their revision regardless. Nothing reaches Kafka, so the notification inbox and the Redis cache fence do not move. After the connector resumes it continues from the slot's confirmed position and delivers every change committed during the outage (at-least-once). Debezium only flushes the confirmed LSN when a real change arrives after a restart, so the experiment commits one more real change before judging the WAL release. The lab samples both slots (pg_replication_slots through the read-only role), the connector states (Connect REST) and the Prometheus alert KafkaConnectorDown every 3 s.",
  concepts: ["replication slot", "retained WAL", "max_slot_wal_keep_size", "at-least-once catch-up", "alert pending / firing / resolved", "application commit independent of the CDC pipeline"],
  params: [sel("connector", "Workload (changes committed during the outage)", "both", ["outbox", "cache", "both"]), sel("method", "Outage method", "pause", ["pause", "stop"]), num("changes", "Changes per workload N", 50, 5, 100, { unit: "changes" }), num("outageSec", "Minimum outage", 60, 50, 180, { unit: "s", note: "extended up to 180 s until the alert is seen firing" })],
  presetSets: [{ label: "pause, both, 50 changes, 60 s", params: { connector: "both", method: "pause", changes: 50, outageSec: 60 } }, { label: "stop Kafka Connect, both", params: { connector: "both", method: "stop", changes: 50, outageSec: 60 } }, { label: "outbox only, pause", params: { connector: "outbox", method: "pause", changes: 30, outageSec: 60 } }],
  invariants: meta([
    ["OUTAGE_APPLIED", "The connector(s) were really not running", "Connect REST reports PAUSED (or no answer when Connect is stopped)"],
    ["COMMITS_CONTINUE", "Application commits continued during the outage", "N confirmed registrations and N metadata commits"],
    ["DOWNSTREAM_MISSING_DURING_OUTAGE", "Nothing reached the downstream during the outage", "0 inbox rows for the outbox events; Redis fence unchanged"],
    ["WAL_RETAINED_GROWS", "Slot lag and retained WAL grew while the connector was down", "retained and lag bytes increased, far below the 256 MB lab limit"],
    ["ALERT_FIRED", "KafkaConnectorDown went pending and then firing", "ALERTS shows firing"],
    ["CONVERGED_NO_LOSS", "After the restart everything converged and no event was lost", "all outbox events in the inbox, every revision on the CDC topic, fence at the final revision, both L1 invalidated"],
    ["SLOTS_PRESERVED", "The slots were never dropped or invalidated", "same slot names, wal_status reserved, active"],
    ["WAL_RELEASED", "The retained WAL returned near zero after recovery", "slot lag back below max(64 KiB, 2 x baseline)"],
    ["ALERT_RESOLVED", "The alert resolved", "KafkaConnectorDown no longer pending or firing"],
  ]),
  sourceFiles: [FILES.connectors, FILES.outboxConnector, "deploy/event-driven/prometheus/alerts.yml", FILES.cdcConsumer, FILES.recorder],
  tests: [TESTS.cdc, TESTS.events],
  limitations: [...EVENT_LIMITATIONS, "Method `stop` stops the whole Kafka Connect worker, so both connectors are down whatever the workload parameter says; method `pause` pauses only the connector(s) of the chosen workload.", "The outage is bounded (default 60 s, extended up to 180 s until the alert is seen firing, aborted at once if a slot retains more than 256 MB). Retained WAL on this mostly idle demo grows slowly (kilobytes to a few megabytes per minute): the figures prove the mechanism and give a growth rate for this machine, they say nothing about a production write rate.", "Prometheus evaluates the alert every 15 s on a 15 s scrape, so the firing time has a resolution of about 15-30 s; `for: 30s` means a shorter outage cannot fire it.", "The firing and resolution times come from polling the ALERTS series through the Prometheus HTTP API every 3 s; Alertmanager is not part of the lab stack, so there is no notification delivery to observe.", "After a Connect restart Debezium reports 'LSN flushing is not allowed yet' until the first real change arrives: the experiment commits one more real change after the recovery before judging the WAL release.", "Slot lag is pg_wal_lsn_diff(current, confirmed_flush_lsn); retained WAL is pg_wal_lsn_diff(current, restart_lsn). WAL that other activity of the database writes during the outage counts too."],
  crossCheck: () => [],
  async prepare(ctx) {
    ctx.onCleanup(async () => { const n = await restoreStack(ctx); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); });
    const p = ctx.params, stop = p.method === "stop";
    const wantOutbox = stop || p.connector !== "cache", wantCache = stop || p.connector !== "outbox";
    ctx.ed.e08 = { wantOutbox, wantCache, outageSec: p.outageSec };
    if (wantOutbox) { await ctx.provisionUsers(p.changes + 1); ctx.evOb = await ctx.edEvent("E08 outbox", p.changes + 10, { waitFence: false }); }
    if (wantCache) ctx.evCache = await ctx.edEvent("E08 cache", 50);
  },
  async warmup(ctx) {
    const x = ctx.ed.e08, { pgx, kafka, notif, prom } = ctx.ed;
    if (x.wantOutbox) { await ctx.fetchParticipants(ctx.params.changes + 1); await ctx.client.warm(4); }
    x.slot0 = {}; for (const s of SLOTS) x.slot0[s] = await pgx.slot(s);
    x.reg0 = await kafka.endOffsets(REG_TOPIC); x.cdc0 = await kafka.endOffsets(CDC_TOPIC);
    x.notif0 = (await notif.state()).json;
    const rules = await prom.alertRules();
    x.ruleLoaded = rules === null ? null : rules.includes(ALERT);
    if (x.ruleLoaded === false) ctx.gap(`Prometheus has not loaded the alert rule ${ALERT} (no rules directory mounted): the alert evidence of this run is not available. Recreate prometheus with the events overlay (scripts/events-up.sh).`);
    if (x.ruleLoaded === null) ctx.gap("Prometheus could not be asked which alert rules are loaded");
    x.alert0 = ((await prom.alerts()) ?? []).filter((a) => a.name === ALERT);
    if (x.alert0.length) ctx.gap(`${ALERT} was already ${x.alert0[0].state} before the outage: the alert evidence of this run is not clean`);
    if (x.wantCache) x.fence0 = fenceOf(await ctx.cl.state(ctx.cl.replicas[0], ctx.evCache.id));
    x.series = Object.fromEntries(SLOTS.flatMap((s) => [[`retained.${s}`, []], [`lag.${s}`, []]]));
    x.states = [];
  },
  async run(ctx) {
    const x = ctx.ed.e08, { pgx, kafka, notif, prom, connect, compose } = ctx.ed, rec = ctx.ed.rec, p = ctx.params;
    const stopMethod = p.method === "stop";
    const affected = stopMethod || p.connector === "both" ? ["otc-cache-cdc", "otc-domain-outbox"] : p.connector === "outbox" ? ["otc-domain-outbox"] : ["otc-cache-cdc"];
    const deadline = Date.now() + HARD_DEADLINE_MS;
    const r1 = ctx.cl.replicas[0];
    x.alertState = { pendingAt: null, firingAt: null, resolvedAt: null, series: [] };
    const sample = async (phase) => {
      const t = new Date().toISOString();
      for (const s of SLOTS) {
        let st = null; try { st = await pgx.slot(s, 20_000); } catch { /* missed sample */ }
        if (st) { x.series[`retained.${s}`].push([t, st.retainedBytes]); x.series[`lag.${s}`].push([t, st.lagBytes]); x.slotLast = { ...(x.slotLast ?? {}), [s]: { ...st, at: t, phase } }; }
      }
      const al = await prom.alerts();
      if (al) {
        const mine = al.filter((a) => a.name === ALERT);
        x.alertState.series.push([t, mine.some((a) => a.state === "firing") ? "firing" : mine.some((a) => a.state === "pending") ? "pending" : "inactive"]);
        if (mine.some((a) => a.state === "pending") && !x.alertState.pendingAt) x.alertState.pendingAt = Date.now();
        if (mine.some((a) => a.state === "firing") && !x.alertState.firingAt) x.alertState.firingAt = Date.now();
        if (!mine.length && x.alertState.firingAt && !x.alertState.resolvedAt && phase === "recovery") x.alertState.resolvedAt = Date.now();
      } else x.alertPromGap = true;
      const cs = {};
      if (stopMethod && phase === "outage") { cs.reachable = await connect.reachable(); }
      else for (const c of affected) { const s = await connect.status(c, 4000); cs[c] = s ? `${s.state}/${s.tasks.map((t) => t.state).join(",")}` : "no answer"; }
      const key = JSON.stringify(cs);
      if (x.lastStates !== key) { x.states.push({ at: t, phase, states: cs }); x.lastStates = key; recordComponent(rec, "debezium", connectorStateOf(cs), `Connect REST poll (${phase}): ${key}`); }
      return { t, cs };
    };

    // ---- baseline
    ctx.progress("RUNNING", 0, 6, "Baseline");
    await sample("baseline");
    x.baseline = JSON.parse(JSON.stringify(x.slotLast ?? {}));

    // ---- outage
    ctx.progress("RUNNING", 1, 6, `Outage: ${stopMethod ? "stopping Kafka Connect" : `pausing ${affected.join(", ")}`}`);
    const fe = faultEntry(rec, { component: "debezium", action: stopMethod ? "docker stop of the kafka-connect container (both connectors down)" : `Connect REST pause of ${affected.join(" and ")}`, mechanism: stopMethod ? "allowlisted docker stop (SIGTERM, 20 s)" : "PUT /connectors/<name>/pause on Kafka Connect (127.0.0.1:8183), allowlisted connectors only" });
    x.outageAt = Date.now();
    let abortReason = null;
    try {
      if (stopMethod) { const r = await compose.act("kafka-connect", "stop"); if (!r.ok) throw new Error("docker stop of kafka-connect failed"); }
      else for (const c of affected) { const r = await connect.act(c, "pause"); if (!r.ok) throw new Error(`pausing ${c} failed (HTTP ${r.status})`); }
      const down = await until(async () => {
        if (stopMethod) { const ins = await compose.inspect("kafka-connect"); return ins && ins.status !== "running" && !(await connect.reachable()) ? { ins } : null; }
        const ss = await Promise.all(affected.map((c) => connect.status(c, 4000)));
        return ss.every((s) => s && s.state === "PAUSED" && s.tasks.every((t) => t.state === "PAUSED")) ? { ss } : null;
      }, { timeoutMs: 60_000, everyMs: 700, signal: ctx.signal });
      x.outageObserved = down ? { at: Date.now() } : null;
      if (down) recordComponent(rec, "debezium", stopMethod ? "stopped" : "paused", stopMethod ? "docker inspect: kafka-connect not running; Connect REST: no answer" : `Connect REST status: ${affected.join(", ")} PAUSED with tasks PAUSED`);
      else ctx.gap("the outage was not observed within 60 s (Connect REST still reports the connectors running)");
      ctx.tl(`outage started (${stopMethod ? "Kafka Connect stopped" : "connectors paused"}); observed ${x.outageObserved ? x.outageObserved.at - x.outageAt : "n/a"} ms after the call`);
      await sample("outage");

      // ---- N changes during the outage
      ctx.progress("RUNNING", 2, 6, "Committing changes during the outage");
      x.changeStart = Date.now();
      if (x.wantOutbox) {
        let i = 0;
        for (const part of ctx.participants.slice(0, p.changes)) { if (ctx.stopped) break; await ctx.join(part, ctx.evOb, { track: false }); ctx.progress("RUNNING", ++i, p.changes, "Registrations during the outage"); }
        await ctx.resolveUncertain();
        x.accepted = ctx.acceptedSet(ctx.evOb).size;
        const conf = await until(async () => (await pgx.registrationCounts(ctx.evOb.id)).confirmed >= x.accepted, { timeoutMs: 90_000, everyMs: 1000, signal: ctx.signal });
        if (!conf) ctx.gap("the registrations made during the outage were not all confirmed within 90 s");
        x.regsDuring = await pgx.registrationCounts(ctx.evOb.id);
        x.outboxDuring = (await pgx.outboxByGroupEvent(ctx.evOb.id)).filter((o) => o.type === "RegistrationConfirmed");
        x.confirmedAt = Date.now();
      }
      if (x.wantCache) {
        x.touches = [];
        for (let i = 0; i < p.changes && !ctx.stopped; i++) { const t = await touch(ctx, r1, ctx.evCache.id); if (t.ok) x.touches.push(t); }
        x.dbDuring = await pgx.groupEvent(ctx.evCache.id);
        x.cacheOutboxDuring = await pgx.cacheOutboxByEvent(ctx.evCache.id);
      }
      x.changesDoneAt = Date.now();
      ctx.tl(`${x.wantOutbox ? `${x.accepted} registrations confirmed (${x.outboxDuring?.length} outbox rows)` : "no registrations"}; ${x.wantCache ? `${x.touches.length} metadata commits (revision ${x.dbDuring?.revision})` : "no metadata commits"}`);

      // ---- hold until the minimum outage is over AND the alert was seen firing (bounded)
      const minEnd = x.outageAt + p.outageSec * 1000, hardEnd = x.outageAt + 180_000;
      for (;;) {
        ctx.progress("RUNNING", 3, 6, `Outage ${Math.round((Date.now() - x.outageAt) / 1000)} s (alert ${x.alertState.firingAt ? "firing" : x.alertState.pendingAt ? "pending" : "not yet pending"})`);
        const s = await sample("outage");
        const worst = Math.max(0, ...SLOTS.map((sl) => x.slotLast?.[sl]?.retainedBytes ?? 0));
        if (walUnsafe(worst)) { abortReason = `retained WAL ${(worst / MIB).toFixed(1)} MiB exceeds the lab safety limit of ${SAFE_WAL_BYTES / MIB} MiB`; break; }
        if (Date.now() >= minEnd && (x.alertState.firingAt || Date.now() >= hardEnd)) break;
        if (ctx.stopped || Date.now() > deadline - 240_000) { abortReason = ctx.stopped ? "the run was stopped" : "the run deadline is near"; break; }
        await sleep(2500, ctx.signal);
      }
      x.outageMs = Date.now() - x.outageAt;
      x.abortReason = abortReason;
      // downstream during the outage
      x.during = {
        retained: Object.fromEntries(SLOTS.map((s) => [s, x.slotLast?.[s]?.retainedBytes ?? null])), lag: Object.fromEntries(SLOTS.map((s) => [s, x.slotLast?.[s]?.lagBytes ?? null])), active: Object.fromEntries(SLOTS.map((s) => [s, x.slotLast?.[s]?.active ?? null])),
        inbox: x.wantOutbox ? await pgx.inboxCount((await pgx.outboxByGroupEvent(ctx.evOb.id)).map((o) => o.id)) : null,
        fence: x.wantCache ? fenceOf(await ctx.cl.state(r1, ctx.evCache.id)) : null,
      };
      try { const e = await kafka.endOffsets(REG_TOPIC); x.during.regGrowth = Object.keys(e).reduce((a, k) => a + (e[k] - (x.reg0[k] ?? 0)), 0); } catch { ctx.gap("the Kafka offsets during the outage could not be read"); }
    } finally {
      // ---- recovery (always)
      ctx.progress("RUNNING", 4, 6, "Recovering");
      x.recoverAt = Date.now();
      try {
        if (stopMethod) await compose.act("kafka-connect", "start");
        else for (const c of affected) await connect.act(c, "resume");
      } catch { /* restoreStack below repairs */ }
    }
    const up = await waitConnectorsRunning(ctx, { timeoutMs: 240_000 });
    x.runningAt = up.ok ? Date.now() : null;
    if (up.ok) { fe.recovered(); recordComponent(rec, "debezium", "recovered", "Connect REST status: both connectors RUNNING with tasks RUNNING"); ctx.tl(`connectors RUNNING ${x.runningAt - x.recoverAt} ms after the resume / start`); }
    else ctx.gap("the connectors were not RUNNING within 240 s of the recovery call");
    // slots active again
    const act = await until(async () => { const st = await Promise.all(SLOTS.map((s) => pgx.slot(s, 20_000).catch(() => null))); return st.every((s) => s?.active) ? st : null; }, { timeoutMs: 120_000, everyMs: 2000, signal: ctx.signal });
    x.slotsActiveAt = act ? Date.now() : null;
    if (!act) ctx.gap("a replication slot was not active again within 120 s of the recovery");

    // one more real change after the recovery (Debezium confirms the LSN only when a real change arrives)
    ctx.progress("RUNNING", 5, 6, "A real change after the recovery, then convergence");
    if (x.wantOutbox) { await ctx.join(ctx.participants[p.changes], ctx.evOb, { track: false }); }
    if (x.wantCache) { const t = await touch(ctx, r1, ctx.evCache.id); if (t.ok) x.touches.push(t); }
    const finalRev = x.wantCache ? Math.max(...x.touches.map((t) => t.revision)) : null;
    x.finalRevision = finalRev;
    const dl = Math.min(deadline, Date.now() + 180_000);
    if (x.wantOutbox) {
      const accepted = ctx.acceptedSet(ctx.evOb).size;
      x.outboxIds = null;
      const done = await until(async () => {
        const ob = (await pgx.outboxByGroupEvent(ctx.evOb.id)).filter((o) => o.type === "RegistrationConfirmed");
        const ids = ob.map((o) => o.id);
        const inbox = await pgx.inboxCount(ids);
        return ob.length >= accepted && inbox.distinct >= ob.length ? { ob, inbox } : null;
      }, { timeoutMs: Math.max(10_000, dl - Date.now()), everyMs: 1500, signal: ctx.signal });
      x.convergedOutboxAt = done ? Date.now() : null;
      if (!done) ctx.gap("the downstream inbox did not catch up with every outbox event within 180 s of the recovery");
      x.outboxFinal = (await pgx.outboxByGroupEvent(ctx.evOb.id)).filter((o) => o.type === "RegistrationConfirmed");
      x.inboxFinal = await pgx.inboxCount(x.outboxFinal.map((o) => o.id));
      x.effectsFinal = await pgx.effectsCount(x.outboxFinal.map((o) => o.id));
    }
    if (x.wantCache) {
      x.conv = await observeConvergence(ctx, ctx.evCache.id, finalRev, { timeoutMs: Math.max(10_000, dl - Date.now()), everyMs: 250 });
      x.convergedCacheAt = x.conv.converged ? Date.now() : null;
      if (!x.conv.converged) ctx.gap("the Redis fence / L1 caches did not reach the final revision within 180 s of the recovery");
      x.dbFinal = await pgx.groupEvent(ctx.evCache.id);
    }
    // WAL release + alert resolution
    const rel = await until(async () => { const s = await sample("recovery"); return SLOTS.every((sl) => walReleased(x.slotLast?.[sl]?.lagBytes, x.baseline?.[sl]?.lagBytes)) && (x.alertState.resolvedAt || x.alertPromGap || !x.alertState.firingAt) ? true : null; }, { timeoutMs: Math.max(10_000, Math.min(150_000, deadline - Date.now())), everyMs: 3000, signal: ctx.signal });
    x.releasedAt = rel ? Date.now() : null;
    if (!rel) ctx.gap("the slot lag was not back near its baseline (or the alert had not resolved) within the recovery window");
    x.final = {}; for (const s of SLOTS) x.final[s] = await pgx.slot(s, 20_000).catch(() => null);
    // CDC and outbox completeness from Kafka
    try {
      if (x.wantCache) {
        const { records } = await cdcRecordsFor(ctx, ctx.evCache.id, x.cdc0);
        x.cdcRevs = new Set(records.map((r) => afterRevision(r)).filter((v) => v !== null));
      }
      if (x.wantOutbox) {
        const end = await kafka.endOffsets(REG_TOPIC);
        const recs = (await kafka.readRange(REG_TOPIC, x.reg0, end)).filter((r) => r.json?.payload?.groupEventId === ctx.evOb.id);
        x.kafkaIds = recs.map((r) => r.headers.eventId ?? r.json?.eventId);
      }
    } catch (err) { ctx.gap(`Kafka could not be read after the recovery: ${String(err.message).slice(0, 100)}`); }
    x.alertSeries = x.alertState.series;
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e08, rec = ctx.ed.rec, p = ctx.params;
    const stopMethod = p.method === "stop";
    const sec = (a, b) => (a && b ? Math.round((b - a) / 100) / 10 : null);
    const retained0 = Math.max(...SLOTS.map((s) => x.baseline?.[s]?.retainedBytes ?? 0)), lag0 = Math.max(...SLOTS.map((s) => x.baseline?.[s]?.lagBytes ?? 0));
    const retainedPeak = Math.max(0, ...SLOTS.flatMap((s) => (x.series?.[`retained.${s}`] ?? []).map((q) => q[1] ?? 0)));
    const lagPeak = Math.max(0, ...SLOTS.flatMap((s) => (x.series?.[`lag.${s}`] ?? []).map((q) => q[1] ?? 0)));
    const growthPerSlot = Object.fromEntries(SLOTS.map((s) => { const a = x.baseline?.[s]?.retainedBytes, b = x.during?.retained?.[s]; return [s, a !== undefined && a !== null && b !== null && b !== undefined && x.outageMs ? Math.round(((b - a) / (x.outageMs / 1000))) : null]; }));
    const lagGrowth = Object.fromEntries(SLOTS.map((s) => [s, x.during?.lag?.[s] !== null && x.baseline?.[s] ? x.during.lag[s] - x.baseline[s].lagBytes : null]));
    const affectedSlots = stopMethod || p.connector === "both" ? SLOTS : p.connector === "outbox" ? ["dbz_outbox_slot"] : ["dbz_cache_slot"];
    const grew = affectedSlots.every((s) => lagGrowth[s] !== null && lagGrowth[s] > 0 && (x.during.retained[s] ?? 0) >= (x.baseline[s]?.retainedBytes ?? 0));
    const outboxIds = (x.outboxFinal ?? []).map((o) => o.id), uniqKafka = new Set(x.kafkaIds ?? []);
    const everyOutboxInKafka = outboxIds.length > 0 && outboxIds.every((id) => uniqKafka.has(id));
    const revsExpected = x.wantCache && x.finalRevision ? Array.from({ length: x.finalRevision - 1 }, (_, i) => i + 2) : [];
    const everyRevision = revsExpected.every((r) => x.cdcRevs?.has(r));
    Object.assign(rec.kpis, { confirmedRegistrations: x.regsDuring?.confirmed ?? null, expectedLogicalEvents: x.wantOutbox ? (x.accepted ?? 0) + 1 : null, committedOutboxRows: x.outboxFinal?.length ?? null, physicalKafkaRecords: x.kafkaIds?.length ?? null, uniqueLogicalEvents: x.wantOutbox ? uniqKafka.size : null, inboxRows: x.inboxFinal?.rows ?? null, businessEffects: x.effectsFinal?.intents ?? null, missingEvents: x.wantOutbox ? outboxIds.filter((id) => !uniqKafka.has(id)).length : null, recoverySeconds: sec(x.recoverAt, Math.max(x.convergedOutboxAt ?? 0, x.convergedCacheAt ?? 0) || null), cdcCapturedEvents: x.cdcRevs ? x.cdcRevs.size : null });
    for (const s of SLOTS) {
      rec.series.push({ name: `retainedWalBytes.${s}`, unit: "bytes", points: x.series?.[`retained.${s}`] ?? [], source: "pg_replication_slots: pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn), read-only role, every ~3 s" });
      rec.series.push({ name: `slotLagBytes.${s}`, unit: "bytes", points: x.series?.[`lag.${s}`] ?? [], source: "pg_replication_slots: pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn)" });
    }
    rec.series.push({ name: "alertKafkaConnectorDown", unit: "0 inactive, 1 pending, 2 firing", points: (x.alertSeries ?? []).map(([t, s]) => [t, s === "firing" ? 2 : s === "pending" ? 1 : 0]), source: "Prometheus ALERTS{alertname=\"KafkaConnectorDown\"} polled every ~3 s" });
    rec.alerts.push({ name: ALERT, firedAt: iso(x.alertState?.firingAt), resolvedAt: iso(x.alertState?.resolvedAt), pendingAt: iso(x.alertState?.pendingAt), source: "Prometheus /api/v1/query ALERTS (polled every ~3 s; rule for: 30 s, evaluation interval 15 s)", note: `outage ${x.outageMs ? Math.round(x.outageMs / 1000) : "n/a"} s` });
    rec.observationWindow = { seconds: x.outageMs ? Math.round(x.outageMs / 1000) : null, reason: "the connector outage: bounded, extended until the alert fired, always restored in a finally" };
    rec.latencyMs.semantics = "no per-event latency is claimed; recovery is measured from the resume / start call to the observed convergence of the downstream (inbox rows, fence and L1 invalidation), polled every 1.5 s / 250 ms.";
    rec.trace.push({ label: "outage", eventId: null, notes: "timestamps are lab-host observations", stages: [stage("business_tx_commit", x.changeStart ?? null, "lab: first change committed during the outage"), stage("cdc_captured", x.runningAt ?? null, "lab: connectors observed RUNNING again (Connect REST)"), stage("fence_advanced", x.convergedCacheAt ?? null, "Redis fence poll (lab)"), stage("effect_committed", x.convergedOutboxAt ?? null, "inbox rows observed (lab poll)")] });
    eov(ctx, "DURING_OUTAGE", "downstream empty, fence unchanged", `inbox rows ${x.during?.inbox?.rows ?? "n/a"}; fence ${x.during?.fence ?? "n/a"} (before ${x.fence0 ?? "n/a"}); Kafka registration records +${x.during?.regGrowth ?? "n/a"}`);
    eov(ctx, "WAL", "grows while down", `retained ${(retained0 / 1024).toFixed(1)} KiB -> ${((Math.max(...SLOTS.map((s) => x.during?.retained?.[s] ?? 0))) / 1024).toFixed(1)} KiB (peak ${(retainedPeak / 1024).toFixed(1)} KiB); lag growth ${JSON.stringify(lagGrowth)} bytes; growth rate ${JSON.stringify(growthPerSlot)} bytes/s`);
    eov(ctx, "ALERT", "pending then firing, then resolved", `pending ${iso(x.alertState?.pendingAt) ?? "never"}, firing ${iso(x.alertState?.firingAt) ?? "never"}, resolved ${iso(x.alertState?.resolvedAt) ?? "never"}`);
    eov(ctx, "RECOVERY", "converged", `connectors RUNNING ${sec(x.recoverAt, x.runningAt) ?? "n/a"} s, slots active ${sec(x.recoverAt, x.slotsActiveAt) ?? "n/a"} s, inbox caught up ${sec(x.recoverAt, x.convergedOutboxAt) ?? "n/a"} s, cache converged ${sec(x.recoverAt, x.convergedCacheAt) ?? "n/a"} s, WAL released ${sec(x.recoverAt, x.releasedAt) ?? "n/a"} s`);
    ctx.ed.summary = `${stopMethod ? "Kafka Connect stopped" : "paused " + (p.connector)} for ${x.outageMs ? Math.round(x.outageMs / 1000) : "?"} s${x.abortReason ? ` (ABORTED: ${x.abortReason})` : ""}; ${x.accepted ?? 0} registrations + ${x.touches?.length ?? 0} metadata commits; during: inbox ${x.during?.inbox?.rows ?? "n/a"}, fence ${x.during?.fence ?? "n/a"}, retained WAL peak ${(retainedPeak / 1024).toFixed(0)} KiB, lag peak ${(lagPeak / 1024).toFixed(0)} KiB; alert ${x.alertState?.firingAt ? "fired" : "did not fire"}${x.alertState?.resolvedAt ? " and resolved" : ""}; after: inbox ${x.inboxFinal?.rows ?? "n/a"}/${outboxIds.length}, fence ${x.conv?.converged ? "converged" : "not converged"}; WAL ${x.releasedAt ? "released" : "NOT released"}`;
    const incomplete = !x.outageObserved || !x.final;
    const slotsOk = SLOTS.every((s) => x.final?.[s] && x.final[s].active && x.final[s].walStatus === "reserved");
    return [
      I("OUTAGE_APPLIED", "The connector(s) were really not running", stopMethod ? "Connect REST unreachable and the container not running" : "Connect REST reports PAUSED with tasks PAUSED", x.outageObserved ? `observed ${x.outageObserved.at - x.outageAt} ms after the call` : "not observed", x.outageObserved ? "PASS" : "FAIL", SRC.connect),
      I("COMMITS_CONTINUE", "Application commits continued during the outage", `${p.changes} confirmed registrations and ${p.changes} metadata commits (per workload)`, `${x.wantOutbox ? `registrations accepted ${x.accepted}, confirmed ${x.regsDuring?.confirmed}, outbox rows ${x.outboxDuring?.length}, duplicate active ${x.regsDuring?.duplicateActive}` : "outbox workload off"}; ${x.wantCache ? `metadata commits ${x.touches?.length}, revision ${x.dbDuring?.revision}, cache outbox rows ${x.cacheOutboxDuring?.rows}` : "cache workload off"}`, verdict((!x.wantOutbox || (x.regsDuring?.confirmed === p.changes && x.accepted === p.changes && x.outboxDuring?.length === p.changes && x.regsDuring?.duplicateActive === 0)) && (!x.wantCache || (x.touches?.length >= p.changes && x.dbDuring?.revision >= p.changes + 1)), incomplete || !x.changesDoneAt), SRC.pg),
      I("DOWNSTREAM_MISSING_DURING_OUTAGE", "Nothing reached the downstream during the outage", "0 inbox rows for the outbox events; Redis fence still at the pre-outage revision", `inbox rows ${x.during?.inbox?.rows ?? "n/a (workload off)"}; fence ${x.during?.fence ?? "n/a (workload off)"} (before ${x.fence0 ?? "n/a"})`, x.during ? verdict((!x.wantOutbox || x.during.inbox?.rows === 0) && (!x.wantCache || x.during.fence === x.fence0)) : "INCONCLUSIVE", `${SRC.notifdb}; ${SRC.state}`),
      I("WAL_RETAINED_GROWS", "Slot lag and retained WAL grew while the connector was down", "lag and retained bytes of the affected slot(s) grew; peak far below 256 MiB", `lag growth ${JSON.stringify(lagGrowth)} bytes; retained ${(retained0 / 1024).toFixed(1)} KiB at the start, peak ${(retainedPeak / 1024).toFixed(1)} KiB; growth rate ${JSON.stringify(growthPerSlot)} bytes/s over ${x.outageMs ? Math.round(x.outageMs / 1000) : "?"} s${x.abortReason ? `; ABORTED: ${x.abortReason}` : ""}`, x.during ? verdict(grew && !x.abortReason) : "INCONCLUSIVE", "PostgreSQL pg_replication_slots (read-only role)"),
      I("ALERT_FIRED", `${ALERT} went pending and then firing`, "firing observed during the outage", `rule loaded in Prometheus: ${x.ruleLoaded}; pending ${iso(x.alertState?.pendingAt) ?? "never"}; firing ${iso(x.alertState?.firingAt) ?? "never"} (${x.alertState?.firingAt ? Math.round((x.alertState.firingAt - x.outageAt) / 1000) + " s after the outage started" : "n/a"})`, (x.alertPromGap || x.ruleLoaded !== true) && !x.alertState?.firingAt ? "INCONCLUSIVE" : verdict(Boolean(x.alertState?.firingAt)), "Prometheus ALERTS"),
      I("CONVERGED_NO_LOSS", "After the restart everything converged and no event was lost", "every outbox event in Kafka and the inbox (one effect each), every revision on the CDC topic, fence at the final revision, both L1 caches invalidated", `${x.wantOutbox ? `outbox ${outboxIds.length}, Kafka unique ${uniqKafka.size} (physical ${x.kafkaIds?.length}), inbox ${x.inboxFinal?.rows} (${x.inboxFinal?.distinct} distinct), intents ${x.effectsFinal?.intents}` : "outbox workload off"}; ${x.wantCache ? `final revision ${x.finalRevision}, CDC revisions seen ${x.cdcRevs ? `${x.cdcRevs.size} distinct (${Math.min(...x.cdcRevs)}..${Math.max(...x.cdcRevs)})` : "n/a"}${everyRevision ? ", every revision 2.." + x.finalRevision + " present" : ", INCOMPLETE"}, fence/L1 converged ${x.conv?.converged}, db revision ${x.dbFinal?.revision}` : "cache workload off"}`, verdict((!x.wantOutbox || (outboxIds.length === (x.accepted ?? 0) + 1 && everyOutboxInKafka && x.inboxFinal?.distinct === outboxIds.length && x.effectsFinal?.intents === outboxIds.length)) && (!x.wantCache || (x.conv?.converged && everyRevision && x.dbFinal?.revision === x.finalRevision)), incomplete || (x.wantOutbox && !x.kafkaIds) || (x.wantCache && !x.cdcRevs)), `${SRC.notifdb}; ${SRC.kafka}; ${SRC.state}`),
      I("SLOTS_PRESERVED", "The replication slots were never dropped or invalidated", "same two slot names exist, wal_status reserved, active", SLOTS.map((s) => `${s}: ${x.final?.[s] ? `${x.final[s].active ? "active" : "INACTIVE"}, ${x.final[s].walStatus}` : "missing"}`).join("; "), x.final ? verdict(slotsOk) : "INCONCLUSIVE", "PostgreSQL pg_replication_slots"),
      I("WAL_RELEASED", "The retained WAL returned near zero after recovery", `slot lag <= max(64 KiB, 2 x baseline ${(lag0 / 1024).toFixed(1)} KiB)`, SLOTS.map((s) => `${s}: lag ${x.final?.[s] ? (x.final[s].lagBytes / 1024).toFixed(1) + " KiB" : "n/a"}, retained ${x.final?.[s] ? (x.final[s].retainedBytes / 1024).toFixed(1) + " KiB" : "n/a"}`).join("; ") + `; released ${sec(x.recoverAt, x.releasedAt) ?? "never"} s after the recovery call`, x.final ? verdict(SLOTS.every((s) => walReleased(x.final[s]?.lagBytes, x.baseline?.[s]?.lagBytes))) : "INCONCLUSIVE", "PostgreSQL pg_replication_slots"),
      I("ALERT_RESOLVED", "The alert resolved after the recovery", "KafkaConnectorDown no longer pending or firing", `resolved ${iso(x.alertState?.resolvedAt) ?? "not observed"}${x.alertState?.resolvedAt ? ` (${sec(x.runningAt ?? x.recoverAt, x.alertState.resolvedAt)} s after the connectors were RUNNING)` : ""}`, !x.alertState?.firingAt ? "INCONCLUSIVE" : x.alertState.resolvedAt ? "PASS" : "FAIL", "Prometheus ALERTS"),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E12
/** One phase's counter deltas. */
async function snap(ctx) { const s = await ctx.ed.notif.state(); const m = await ctx.ed.notif.metrics(); return { counters: s.json?.counters ?? null, fault: s.json?.fault ?? null, retries: m?.retries ?? null, at: Date.now() }; }
async function waitCounter(ctx, base, key, target, timeoutMs) {
  return until(async () => { const s = await ctx.ed.notif.state(3000); return s.status === 200 && s.json.counters[key] - base.counters[key] >= target ? s.json : null; }, { timeoutMs, everyMs: 400, signal: ctx.signal });
}
const waitInbox = (ctx, groupId, timeoutMs) => until(async () => { const r = await ctx.ed.pgx.inboxByGroupEvent(groupId); return r.length ? r : null; }, { timeoutMs, everyMs: 400, signal: ctx.signal });

export const E12 = {
  ...common, id: "E12", key: "retry-and-dead-letter", title: "Retry and dead-letter handling", dashboard: "kafka", needs: ["kafka", "notif"], streaming: ["notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["kafka", "consumer", "inbox"],
  faults: [{ component: "consumer", action: "inject transient and permanent processing failures; produce malformed and unsupported-version records", mechanism: "POST /faults on notification-service (TRANSIENT_ERROR, PERMANENT_ERROR), POST /publish-poison, and the allowlisted Kafka producer (synthetic header)" }],
  summary: "Failures are injected on purpose. A transient error is retried a bounded number of times and then succeeds (one effect); when it never stops it is dead-lettered after exactly the configured retries; a permanent business error and malformed or unsupported-version records go straight to events.Registration.DLT with their original key, bytes and error headers; a following valid event on the same partitions is still processed; nothing is silently lost; a SYNTHETIC dead-lettered record can be replayed once and the replay is idempotent.",
  architecture: "The consumer classifies every failure. Transient (deadlock, serialization, unexpected, the injected transient error) is retried in place with exponential backoff (200 ms x 2, capped 10 s) up to notification.retry.max-retries (6), then dead-lettered; a permanent business error is dead-lettered at the first failure (permanent-error-retries = 0); an invalid or unsupported-schema envelope is non-retryable and dead-lettered immediately; a database outage is retried forever and never dead-lettered. The dead-letter publisher keeps the record's key, value bytes and headers and adds kafka_dlt-* headers (original topic, partition, offset, exception class); the source offset is committed only after the DLT write is acknowledged, so a record is never lost because the DLT was unavailable. Retries happen in place (a seek back), so the partition order is preserved and no retry topics exist. The experiment drives each class through the notification lab endpoint and the allowlisted producer, reads the DLT back from Kafka, counts the consumer's own meters (otc.consumer.events by outcome and otc.consumer.retries), and checks the conservation law produced = processed + dead-lettered + in flight (0). A replay of a synthetic DLT record goes through the lab endpoint, which refuses anything not marked synthetic.",
  concepts: ["bounded retry with backoff", "transient vs permanent failures", "dead-letter topic", "byte-faithful DLT", "no head-of-line blocking", "idempotent replay", "conservation of events"],
  params: [num("transientFailures", "Transient failures before success", 3, 1, 6, { unit: "failures" }), num("maxRetries", "Configured retry bound of the consumer", 6, 1, 12, { unit: "retries", note: "notification.retry.max-retries; used to size the exhaustion test" })],
  presetSets: [{ label: "default (3 transient, 6 retries)", params: { transientFailures: 3, maxRetries: 6 } }],
  invariants: meta([
    ["TRANSIENT_RETRIED_THEN_SUCCESS", "A transient error is retried and then succeeds once", "failed +T, retries +T, processed +1, one inbox row and one effect"],
    ["RETRIES_BOUNDED", "A permanent transient fault stops at the retry bound", "failed +(R+1), retries +R, dlt +1, no inbox row"],
    ["PERMANENT_TO_DLT", "A permanent business error is dead-lettered without retry", "failed +1, retries +0, dlt +1, no inbox row"],
    ["MALFORMED_AND_UNSUPPORTED_TO_DLT", "Malformed, unsupported-version and missing-field records reach the DLT byte-faithfully", "3 DLT records with the original key and bytes, kafka_dlt-* headers; invalid +3, dlt +3"],
    ["PARTITION_NOT_STALLED", "A following valid event on the same partitions is processed", "inbox row for each follow-up; group lag 0"],
    ["NOTHING_SILENTLY_LOST", "produced = processed + dead-lettered + in flight", "all counts add up and the lag is 0"],
    ["REPLAY_WORKS_AND_IDEMPOTENT", "Replay of a synthetic DLT record works once and is idempotent", "first replay: one effect; second: duplicate +1, still one effect"],
    ["REPLAY_REFUSED_WHEN_UNAVAILABLE", "A replay of a record that does not exist is refused", "HTTP 422"],
  ]),
  sourceFiles: [FILES.notifListener, FILES.notifLab, "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/DltRecoverer.java", "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/FailureClassifier.java", "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/DltReplayService.java"],
  tests: [TESTS.notif],
  limitations: [...EVENT_LIMITATIONS, "The retry bound is a configuration value of the service (notification.retry.max-retries, default 6) that the lab cannot read: it is a parameter of the experiment and the observed retries are compared with it.", "The lab can only produce records that carry the header x-lab-synthetic:true, so the refusal of a replay of a NON-synthetic record cannot be provoked here (it is covered by the DltReplayService tests of notification-service); the experiment shows the refusal for a record that does not exist (HTTP 422) and that the replay endpoint works for synthetic records.", "Retry counts come from the service's own meters (otc.consumer.retries and otc.consumer.events{outcome}) read from its actuator endpoint before and after each phase; no other consumer traffic is expected, an unexplained surplus makes the phase INCONCLUSIVE rather than PASS.", "Kafka console-consumer header output is split at commas, so a kafka_dlt-exception-message value containing commas may be cut; the exception class header is used for the evidence.", "Retries use real wall-clock backoff (about 12.6 s for 6 retries), so this experiment takes one to two minutes."],
  async prepare(ctx) { ctx.onCleanup(async () => { try { await ctx.ed.notif.faults("NONE", 1); } catch { /* best effort */ } const n = await restoreStack(ctx, { wait: false }); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); }); ctx.ed.e12 = { phases: {} }; },
  async warmup(ctx) { const x = ctx.ed.e12; x.dltStart = await ctx.ed.kafka.endOffsets(DLT_TOPIC); x.regStart = await ctx.ed.kafka.endOffsets(REG_TOPIC); x.s0 = await snap(ctx); },
  async run(ctx) {
    const x = ctx.ed.e12, { notif, pgx, kafka } = ctx.ed, p = ctx.params;
    const T = p.transientFailures, R = p.maxRetries;
    const produceOne = async (env) => { await kafka.produce(REG_TOPIC, [toRecord(env)]); return env; };
    const effectOf = async (env) => ({ inbox: await pgx.inboxByEventIds([env.eventId]), effects: await pgx.effectsByEventIds([env.eventId]) });
    const disarm = async () => { const s = (await notif.state()).json; x.leftover = (x.leftover ?? 0) + (s?.fault?.remaining ?? 0); if (s?.fault?.mode && s.fault.mode !== "NONE") await notif.faults("NONE", 1); return s?.fault?.remaining ?? 0; };
    const keys = {};

    // (a) transient error T times, then success
    ctx.progress("RUNNING", 0, 6, `(a) transient error x${T}`);
    {
      const base = await snap(ctx); const env = envelope({ participantRef: "lab-transient" });
      await notif.faults("TRANSIENT_ERROR", T);
      await produceOne(env);
      const r = await waitInbox(ctx, env.payload.groupEventId, 90_000);
      await sleep(1500, ctx.signal);
      const after = await snap(ctx); const e = await effectOf(env);
      x.phases.a = { env, base, after, ok: Boolean(r), inbox: e.inbox, effects: e.effects, leftover: await disarm() };
      ctx.tl(`(a) failed +${delta(base.counters, after.counters, "failed")}, retries +${delta(base, after, "retries")}, processed +${delta(base.counters, after.counters, "processed")}, inbox ${e.inbox.rows}`);
    }
    // (a2) transient error that never stops: dead-lettered after exactly R retries
    ctx.progress("RUNNING", 1, 6, `(a2) transient error x${R + 1}: retry bound`);
    {
      const base = await snap(ctx); const env = envelope({ participantRef: "lab-transient-exhaust" });
      await notif.faults("TRANSIENT_ERROR", R + 1);
      await produceOne(env);
      const r = await waitCounter(ctx, base, "dlt", 1, 120_000);
      await sleep(1000, ctx.signal);
      const after = await snap(ctx); const e = await effectOf(env);
      x.phases.a2 = { env, base, after, ok: Boolean(r), inbox: e.inbox, effects: e.effects, leftover: await disarm() };
      keys.a2 = env.aggregateId;
      ctx.tl(`(a2) failed +${delta(base.counters, after.counters, "failed")}, retries +${delta(base, after, "retries")}, dlt +${delta(base.counters, after.counters, "dlt")}, inbox ${e.inbox.rows}`);
    }
    // (b) permanent business error
    ctx.progress("RUNNING", 2, 6, "(b) permanent business error");
    {
      const base = await snap(ctx); const env = envelope({ participantRef: "lab-permanent" });
      await notif.faults("PERMANENT_ERROR", 1);
      await produceOne(env);
      const r = await waitCounter(ctx, base, "dlt", 1, 60_000);
      await sleep(1000, ctx.signal);
      const after = await snap(ctx); const e = await effectOf(env);
      x.phases.b = { env, base, after, ok: Boolean(r), inbox: e.inbox, effects: e.effects, leftover: await disarm() };
      keys.b = env.aggregateId;
      ctx.tl(`(b) failed +${delta(base.counters, after.counters, "failed")}, retries +${delta(base, after, "retries")}, dlt +${delta(base.counters, after.counters, "dlt")}, inbox ${e.inbox.rows}`);
    }
    // (c) malformed, unsupported version, missing required field
    ctx.progress("RUNNING", 3, 6, "(c) malformed, unsupported version, missing field");
    {
      const base = await snap(ctx);
      const poison = await notif.publishPoison();
      const v99 = envelope({ schemaVersion: 99, participantRef: "lab-v99" });
      const missing = without(envelope({ participantRef: "lab-missing" }), "eventId");
      await kafka.produce(REG_TOPIC, [toRecord(v99), toRecord(missing)]);
      const r = await waitCounter(ctx, base, "dlt", 3, 90_000);
      await sleep(1000, ctx.signal);
      const after = await snap(ctx);
      x.phases.c = { base, after, ok: Boolean(r), poisonKey: poison.json?.key ?? null, poisonStatus: poison.status, v99, missing: { key: missing.aggregateId, value: JSON.stringify(missing) } };
      keys.poison = x.phases.c.poisonKey; keys.v99 = v99.aggregateId; keys.missing = missing.aggregateId;
      ctx.tl(`(c) invalid +${delta(base.counters, after.counters, "invalid")}, dlt +${delta(base.counters, after.counters, "dlt")}, failed +${delta(base.counters, after.counters, "failed")}`);
    }
    // the DLT, read back
    ctx.progress("RUNNING", 4, 6, "Reading the dead-letter topic");
    const dltEnd = await kafka.endOffsets(DLT_TOPIC);
    x.dltEnd = dltEnd;
    x.dlt = dltView(await kafka.readRange(DLT_TOPIC, x.dltStart, dltEnd));
    // follow-ups on the partitions of every dead-lettered key
    const partitions = new Set(Object.values(keys).filter(Boolean).map((k) => partitionFor(k, 3)));
    x.followPartitions = [...partitions].sort();
    x.followUps = [];
    for (const part of x.followPartitions) {
      const id = idForPartition(part);
      if (!id) { ctx.gap(`no registration id found for partition ${part}`); continue; }
      const env = envelope({ registrationId: id, participantRef: "lab-follow" });
      await produceOne(env);
      const r = await waitInbox(ctx, env.payload.groupEventId, 60_000);
      x.followUps.push({ partition: part, env, ok: Boolean(r) });
    }
    await sleep(1500, ctx.signal);
    x.afterAll = await snap(ctx);
    try { const d = await kafka.describeGroup("notification-service"); x.lagAfter = groupLag(d.rows, REG_TOPIC); } catch { ctx.gap("the group lag could not be read after the phases"); }
    // (d) replay of the permanently failed record (a synthetic DLT record whose content is valid)
    ctx.progress("RUNNING", 5, 6, "(d) replay");
    {
      const rec = x.dlt.find((r) => r.key === keys.b);
      x.replay = { record: rec ? { partition: rec.partition, offset: rec.offset, synthetic: rec.synthetic } : null };
      if (rec) {
        const base = await snap(ctx);
        const r1 = await notif.replay(rec.partition, rec.offset);
        x.replay.first = { status: r1.status, body: r1.json };
        const got = await waitInbox(ctx, x.phases.b.env.payload.groupEventId, 60_000);
        await sleep(1000, ctx.signal);
        const mid = await snap(ctx); const e1 = await effectOf(x.phases.b.env);
        const r2 = await notif.replay(rec.partition, rec.offset);
        x.replay.second = { status: r2.status, body: r2.json };
        const dup = await waitCounter(ctx, mid, "duplicate", 1, 60_000);
        await sleep(1000, ctx.signal);
        const end = await snap(ctx); const e2 = await effectOf(x.phases.b.env);
        Object.assign(x.replay, { base, mid, end, applied: Boolean(got), e1, e2, duplicateSeen: Boolean(dup) });
        const r3 = await notif.replay(0, 999_999);
        x.replay.missing = { status: r3.status, body: r3.json };
        x.replay.dltAfter = await kafka.endOffsets(DLT_TOPIC);
      } else ctx.gap("the permanently failed record was not found on the DLT, so the replay could not be tried");
    }
    x.sEnd = await snap(ctx);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e12, rec = ctx.ed.rec, p = ctx.params, T = p.transientFailures, R = p.maxRetries;
    const d = (a, b, k) => (a?.counters && b?.counters ? b.counters[k] - a.counters[k] : null);
    const rr = (a, b) => (a && b && a.retries !== null && b.retries !== null ? b.retries - a.retries : null);
    const ph = x.phases ?? {};
    const A = ph.a, A2 = ph.a2, B = ph.b, C = ph.c;
    const find = (key) => (x.dlt ?? []).find((r) => r.key === key);
    const poisonRec = find(C?.poisonKey), v99Rec = find(C?.v99?.aggregateId), missRec = find(C?.missing?.key);
    const faithful = (r, bytes) => Boolean(r) && r.value.trim() === bytes;
    const hdr = (r) => Boolean(r) && r.originalTopic === "events.Registration" && Boolean(r.exceptionClass) && r.synthetic;
    const aRec = find(A2?.env?.aggregateId), bRec = find(B?.env?.aggregateId);
    const physicalDlt = (x.dlt ?? []).length;
    const produced = 1 + 1 + 1 + 3 + (x.followUps?.length ?? 0);
    const processedBeforeReplay = d(x.s0, x.afterAll, "processed"), dltBeforeReplay = d(x.s0, x.afterAll, "dlt"), dupBeforeReplay = d(x.s0, x.afterAll, "duplicate");
    const conserved = processedBeforeReplay !== null && processedBeforeReplay + dltBeforeReplay + dupBeforeReplay === produced && x.lagAfter?.total === 0;
    Object.assign(rec.kpis, { expectedLogicalEvents: produced, dltRecords: physicalDlt, duplicateDeliveries: d(x.s0, x.sEnd, "duplicate"), inboxRows: (A?.inbox?.rows ?? 0) + (x.followUps?.length ?? 0) + (x.replay?.e2?.inbox?.rows ?? 0), businessEffects: (A?.effects?.intents ?? 0) + (x.followUps?.length ?? 0) + (x.replay?.e2?.effects?.intents ?? 0), missingEvents: processedBeforeReplay === null ? null : produced - (processedBeforeReplay + dltBeforeReplay + dupBeforeReplay) });
    rec.latencyMs.semantics = "no latency is claimed; the retry timings are real wall-clock backoff (200 ms, 400, 800, ... capped 10 s) and are not measured separately.";
    const row = (label, a, b, keysOrdered) => `${label}: ${keysOrdered.map(([k, n]) => `${n} ${d(a, b, k) >= 0 ? "+" : ""}${d(a, b, k)}`).join(", ")}, retries +${rr(a, b)}`;
    eov(ctx, "A_TRANSIENT", `failed +${T}, retries +${T}, processed +1, inbox 1`, A ? `${row("", A.base, A.after, [["failed", "failed"], ["processed", "processed"], ["dlt", "dlt"]])}, inbox ${A.inbox.rows}, intents ${A.effects.intents}` : "not run");
    eov(ctx, "A2_RETRY_BOUND", `failed +${R + 1}, retries +${R}, dlt +1, inbox 0`, A2 ? `${row("", A2.base, A2.after, [["failed", "failed"], ["dlt", "dlt"], ["processed", "processed"]])}, inbox ${A2.inbox.rows}; fault left over ${A2.leftover}` : "not run");
    eov(ctx, "B_PERMANENT", "failed +1, retries +0, dlt +1, inbox 0", B ? `${row("", B.base, B.after, [["failed", "failed"], ["dlt", "dlt"]])}, inbox ${B.inbox.rows}` : "not run");
    eov(ctx, "C_POISON", "invalid +3, dlt +3, failed +0", C ? `${row("", C.base, C.after, [["invalid", "invalid"], ["dlt", "dlt"], ["failed", "failed"]])}` : "not run");
    eov(ctx, "CONSERVATION", `produced ${produced} = processed + dlt + duplicate + in flight (0)`, `processed ${processedBeforeReplay}, dlt ${dltBeforeReplay}, duplicate ${dupBeforeReplay}, lag ${x.lagAfter?.total ?? "n/a"}`);
    eov(ctx, "REPLAY", "applied once; second replay a duplicate; missing offset refused", x.replay?.first ? `first HTTP ${x.replay.first.status} (inbox ${x.replay.e1?.inbox.rows}), second HTTP ${x.replay.second?.status} (duplicate +${d(x.replay.mid, x.replay.end, "duplicate")}, inbox ${x.replay.e2?.inbox.rows}), missing offset HTTP ${x.replay.missing?.status}` : "not run");
    for (const r of [aRec, bRec, poisonRec, v99Rec, missRec].filter(Boolean)) rec.trace.push({ label: `DLT ${r.exceptionClass ?? "?"}`, eventId: r.json?.eventId ?? null, notes: `key ${r.key.slice(0, 40)}; original ${r.originalTopic} partition ${r.originalPartition}; DLT offset ${r.offset}`, stages: [stage("kafka_record", r.timestamp ?? null, "Kafka DLT record timestamp"), stage("duplicate_rejected", null, "unavailable")] });
    ctx.ed.summary = `transient x${T}: retries +${rr(A?.base, A?.after)}, one effect (inbox ${A?.inbox?.rows}); bound ${R}: retries +${rr(A2?.base, A2?.after)}, dlt +${d(A2?.base, A2?.after, "dlt")}; permanent: dlt +${d(B?.base, B?.after, "dlt")}, retries +${rr(B?.base, B?.after)}; poison/v99/missing: dlt +${d(C?.base, C?.after, "dlt")}, invalid +${d(C?.base, C?.after, "invalid")}; ${physicalDlt} DLT record(s); follow-ups ${(x.followUps ?? []).filter((f) => f.ok).length}/${x.followUps?.length ?? 0}; replay ${x.replay?.first ? `HTTP ${x.replay.first.status}, then duplicate +${d(x.replay.mid, x.replay.end, "duplicate")}` : "not run"}`;
    const incomplete = !A || !A2 || !B || !C || !x.dlt;
    return [
      I("TRANSIENT_RETRIED_THEN_SUCCESS", "A transient error is retried and then succeeds once", `failed +${T}, retries +${T}, processed +1, dlt +0, one inbox row and one effect`, A ? `failed +${d(A.base, A.after, "failed")}, retries +${rr(A.base, A.after)}, processed +${d(A.base, A.after, "processed")}, dlt +${d(A.base, A.after, "dlt")}; inbox ${A.inbox.rows}, intents ${A.effects.intents}` : "not run", verdict(A && d(A.base, A.after, "failed") === T && rr(A.base, A.after) === T && d(A.base, A.after, "processed") === 1 && d(A.base, A.after, "dlt") === 0 && A.inbox.rows === 1 && A.effects.intents === 1, !A || !A.ok), `${SRC.notif}; ${SRC.notifdb}`),
      I("RETRIES_BOUNDED", "A fault that never stops is dead-lettered after exactly the retry bound", `failed +${R + 1}, retries +${R}, dlt +1, no inbox row, no fault left`, A2 ? `failed +${d(A2.base, A2.after, "failed")}, retries +${rr(A2.base, A2.after)}, dlt +${d(A2.base, A2.after, "dlt")}; inbox ${A2.inbox.rows}; DLT record ${aRec ? `present (${aRec.exceptionClass})` : "MISSING"}; faults left over ${A2.leftover}` : "not run", verdict(A2 && d(A2.base, A2.after, "failed") === R + 1 && rr(A2.base, A2.after) === R && d(A2.base, A2.after, "dlt") === 1 && A2.inbox.rows === 0 && Boolean(aRec) && A2.leftover === 0, !A2 || !A2.ok), `${SRC.notif}; ${SRC.kafka}`),
      I("PERMANENT_TO_DLT", "A permanent business error is dead-lettered without retry", "failed +1, retries +0, dlt +1, no inbox row, DLT record with the original bytes", B ? `failed +${d(B.base, B.after, "failed")}, retries +${rr(B.base, B.after)}, dlt +${d(B.base, B.after, "dlt")}; inbox ${B.inbox.rows}; DLT ${bRec ? `${bRec.exceptionClass}, bytes ${faithful(bRec, JSON.stringify(B.env)) ? "identical" : "DIFFER"}` : "MISSING"}` : "not run", verdict(B && d(B.base, B.after, "failed") === 1 && rr(B.base, B.after) === 0 && d(B.base, B.after, "dlt") === 1 && B.inbox.rows === 0 && faithful(bRec, JSON.stringify(B.env)) && hdr(bRec), !B || !B.ok), `${SRC.notif}; ${SRC.kafka}`),
      I("MALFORMED_AND_UNSUPPORTED_TO_DLT", "Malformed, unsupported-version and missing-field records reach the DLT byte-faithfully", "3 DLT records with the original key and bytes and kafka_dlt-* headers; invalid +3, dlt +3, failed +0", C ? `invalid +${d(C.base, C.after, "invalid")}, dlt +${d(C.base, C.after, "dlt")}, failed +${d(C.base, C.after, "failed")}; poison ${poisonRec ? `${poisonRec.exceptionClass}, bytes ${poisonRec.value.trim() === "not-json-poison" ? "identical" : "DIFFER"}` : "MISSING"}; v99 ${v99Rec ? `${v99Rec.exceptionClass}, bytes ${faithful(v99Rec, JSON.stringify(C.v99)) ? "identical" : "DIFFER"}` : "MISSING"}; missing field ${missRec ? `${missRec.exceptionClass}, bytes ${faithful(missRec, C.missing.value) ? "identical" : "DIFFER"}` : "MISSING"}` : "not run", verdict(C && d(C.base, C.after, "invalid") === 3 && d(C.base, C.after, "dlt") === 3 && d(C.base, C.after, "failed") === 0 && poisonRec?.value.trim() === "not-json-poison" && faithful(v99Rec, JSON.stringify(C.v99)) && faithful(missRec, C.missing.value) && hdr(poisonRec) && hdr(v99Rec) && hdr(missRec) && v99Rec.exceptionClass === "UnsupportedSchemaException", !C || !C.ok || !x.dlt), `${SRC.notif}; ${SRC.kafka}`),
      I("PARTITION_NOT_STALLED", "A following valid event on the same partitions is processed", "an inbox row for a follow-up on each partition of a dead-lettered key; group lag 0", `partitions ${x.followPartitions?.join(",")}: ${(x.followUps ?? []).map((f) => `p${f.partition} ${f.ok ? "processed" : "NOT processed"}`).join(", ")}; lag ${x.lagAfter?.total ?? "n/a"}`, verdict((x.followUps ?? []).length > 0 && x.followUps.every((f) => f.ok) && x.lagAfter?.total === 0, !x.lagAfter || incomplete), `${SRC.notifdb}; ${SRC.kafka}`),
      I("NOTHING_SILENTLY_LOST", "produced = processed + dead-lettered + in flight", `produced ${produced}; processed + dlt + duplicate = ${produced}; lag 0`, `processed ${processedBeforeReplay}, dlt ${dltBeforeReplay}, duplicate ${dupBeforeReplay}; lag ${x.lagAfter?.total ?? "n/a"}; ${physicalDlt} record(s) on the DLT`, verdict(conserved && physicalDlt === dltBeforeReplay, incomplete || !x.lagAfter || processedBeforeReplay === null), `${SRC.notif}; ${SRC.kafka}`),
      I("REPLAY_WORKS_AND_IDEMPOTENT", "A synthetic DLT record can be replayed once and the replay is idempotent", "first replay: HTTP 200 and one inbox row / effect; second replay: duplicate +1 and still one effect", x.replay?.first ? `first HTTP ${x.replay.first.status}: inbox ${x.replay.e1?.inbox.rows}, intents ${x.replay.e1?.effects.intents}; second HTTP ${x.replay.second?.status}: duplicate +${d(x.replay.mid, x.replay.end, "duplicate")}, inbox ${x.replay.e2?.inbox.rows}, intents ${x.replay.e2?.effects.intents}` : "not run", verdict(x.replay?.first?.status === 200 && x.replay.e1?.inbox.rows === 1 && x.replay.e1?.effects.intents === 1 && x.replay.second?.status === 200 && d(x.replay.mid, x.replay.end, "duplicate") === 1 && x.replay.e2?.inbox.rows === 1 && x.replay.e2?.effects.intents === 1, !x.replay?.first || !x.replay.applied), `${SRC.notif}; ${SRC.notifdb}`),
      I("REPLAY_REFUSED_WHEN_UNAVAILABLE", "A replay of a record that does not exist is refused", "HTTP 422 and nothing published", x.replay?.missing ? `HTTP ${x.replay.missing.status}: ${x.replay.missing.body?.error ?? ""}` : "not run", x.replay?.missing ? verdict(x.replay.missing.status === 422) : "INCONCLUSIVE", SRC.notif),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E13
export const E13 = {
  ...common, id: "E13", key: "schema-compatibility", title: "Event schema compatibility", dashboard: "outbox", needs: ["kafka", "notif"], streaming: ["notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["kafka", "consumer", "inbox"],
  faults: [{ component: "kafka", action: "produce envelopes of schema v1, an additive v2, an unsupported v99 and records with a missing required field", mechanism: "allowlisted Kafka producer to events.Registration (header x-lab-synthetic)" }],
  summary: "Envelopes of schema version 1, an additive version 2 (unknown extra fields), an unsupported version 99 and records with a missing required field are produced with fresh registration ids. v1 and v2 must be consumed with the correct effect; version 99 and the malformed records must fail safely into the dead-letter topic with an error that names why.",
  architecture: "The consumer is a tolerant reader (ADR-10): schemaVersion 1 is the contract and 2 is its additive evolution, so the JSON tree is parsed field by field and every unknown field on either version is ignored; any other version raises UnsupportedSchemaException and any missing or malformed required field InvalidEventException, both non-retryable, so the record is dead-lettered at once with its bytes and a kafka_dlt-exception-fqcn header. The experiment produces n records of each kind with fresh ids, then reads PostgreSQL (inbox rows and projection rows per version group), the DLT (class of the exception per record) and the consumer's meters. The consumer has no per-version counter: the version of each processed event is therefore derived from the lab's own bookkeeping (which ids were produced as which version) and verified in the inbox, and the rejected ones are classified from the DLT.",
  concepts: ["tolerant reader", "additive schema evolution", "unsupported version fails safely", "dead-letter classification"],
  params: [num("perVersion", "Records per kind", 5, 1, 50, { unit: "records" })],
  presetSets: [{ label: "5 per kind", params: { perVersion: 5 } }, { label: "25 per kind", params: { perVersion: 25 } }],
  invariants: meta([
    ["V1_CONSUMED", "Schema v1 records are consumed with the correct effect", "n inbox rows and n CONFIRMED projections"],
    ["V2_ADDITIVE_CONSUMED", "Additive v2 records (unknown fields) are consumed with the correct effect", "n inbox rows and n CONFIRMED projections"],
    ["V99_TO_DLT", "Unsupported version 99 fails safely into the DLT", "n DLT records with UnsupportedSchemaException and no inbox row"],
    ["MISSING_FIELD_TO_DLT", "A missing required field fails safely into the DLT", "n DLT records with InvalidEventException and no inbox row"],
    ["COUNTS_OBSERVABLE", "The per-version outcome is observable", "processed +2n, invalid +2n, dlt +2n; per-version counts derived and stated"],
  ]),
  sourceFiles: ["Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/event/EventParser.java", FILES.notifListener, "docs/EVENT_DRIVEN_ARCHITECTURE_DESIGN.md"],
  tests: [TESTS.notif],
  limitations: [...EVENT_LIMITATIONS, "notification-service exposes no per-schema-version counter. Per-version counts are derived: the lab knows which ids it produced as which version, verifies that exactly those ids have inbox rows (v1, v2) or DLT records (v99, missing field), and reads the totals from otc.consumer.events{outcome}. A production service would need a schema-version label (bounded: 1, 2, other) to make versions observable by metric alone.", "Records are produced by the lab (synthetic header, fresh UUIDs, random group event ids), not by the real outbox; the real producer only emits schemaVersion 1 today.", "The DLT is read back by a console consumer; header output is comma-split, so only the exception class (not its message) is used as evidence."],
  async prepare(ctx) { ctx.onCleanup(async () => { const n = await restoreStack(ctx, { wait: false }); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); }); ctx.ed.e13 = {}; },
  async warmup(ctx) { const x = ctx.ed.e13; x.dltStart = await ctx.ed.kafka.endOffsets(DLT_TOPIC); x.s0 = await snap(ctx); },
  async run(ctx) {
    const x = ctx.ed.e13, { kafka, pgx } = ctx.ed, n = ctx.params.perVersion;
    const g1 = crypto.randomUUID(), g2 = crypto.randomUUID();
    x.v1 = Array.from({ length: n }, () => envelope({ groupEventId: g1, participantRef: "lab-v1" }));
    x.v2 = Array.from({ length: n }, () => additiveV2(envelope({ groupEventId: g2, participantRef: "lab-v2" })));
    x.v99 = Array.from({ length: n }, () => envelope({ schemaVersion: 99, participantRef: "lab-v99" }));
    x.missing = Array.from({ length: n }, (_, i) => without(envelope({ participantRef: "lab-missing" }), REQUIRED_FIELDS[i % REQUIRED_FIELDS.length]));
    x.missingField = x.missing.map((_, i) => REQUIRED_FIELDS[i % REQUIRED_FIELDS.length]);
    x.g1 = g1; x.g2 = g2;
    // interleave the kinds so that a rejected record sits between valid ones on the same partitions
    const all = []; for (let i = 0; i < n; i++) all.push(x.v1[i], x.v2[i], x.v99[i], x.missing[i]);
    ctx.progress("RUNNING", 0, 3, `Producing ${all.length} records`);
    x.producedAt = Date.now();
    await kafka.produce(REG_TOPIC, all.map((e) => ({ key: e.aggregateId ?? e.payload?.registrationId ?? crypto.randomUUID(), value: JSON.stringify(e) })));
    ctx.progress("RUNNING", 1, 3, "Waiting for the consumer");
    const ok = await until(async () => { const s = await ctx.ed.notif.state(3000); return s.status === 200 && (s.json.counters.processed - x.s0.counters.processed) >= 2 * n && (s.json.counters.dlt - x.s0.counters.dlt) >= 2 * n ? s.json : null; }, { timeoutMs: 150_000, everyMs: 500, signal: ctx.signal });
    if (!ok) ctx.gap("the consumer did not finish the 4n records within 150 s");
    await sleep(1500, ctx.signal);
    x.after = await snap(ctx);
    ctx.progress("RUNNING", 2, 3, "Verifying");
    x.inbox1 = await pgx.inboxCount(x.v1.map((e) => e.eventId)); x.inbox2 = await pgx.inboxCount(x.v2.map((e) => e.eventId));
    x.inbox99 = await pgx.inboxCount(x.v99.map((e) => e.eventId));
    x.inboxMissing = await pgx.inboxCount(x.missing.map((e) => e.eventId).filter(Boolean));
    x.proj1 = await pgx.projectionByGroupEvent(g1); x.proj2 = await pgx.projectionByGroupEvent(g2);
    x.eff1 = await pgx.effectsCount(x.v1.map((e) => e.eventId)); x.eff2 = await pgx.effectsCount(x.v2.map((e) => e.eventId));
    x.dltEnd = await kafka.endOffsets(DLT_TOPIC);
    x.dlt = dltView(await kafka.readRange(DLT_TOPIC, x.dltStart, x.dltEnd));
    try { const d = await kafka.describeGroup("notification-service"); x.lag = groupLag(d.rows, REG_TOPIC); } catch { ctx.gap("the group lag could not be read"); }
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e13, rec = ctx.ed.rec, n = ctx.params.perVersion;
    const d = (k) => (x.s0?.counters && x.after?.counters ? x.after.counters[k] - x.s0.counters[k] : null);
    const byKey = new Map((x.dlt ?? []).map((r) => [r.key, r]));
    const v99Dlt = (x.v99 ?? []).map((e) => byKey.get(e.aggregateId)).filter(Boolean);
    const missDlt = (x.missing ?? []).map((e) => byKey.get(e.aggregateId ?? e.payload?.registrationId)).filter(Boolean);
    const missingKeys = (x.missing ?? []).filter((e) => e.aggregateId).length;
    const same = (list, envs) => list.every((r, i) => r.value.trim() === JSON.stringify(envs.find((e) => (e.aggregateId ?? e.payload?.registrationId) === r.key)));
    const proj = (list) => list.length === n && list.every((r) => r.status === "CONFIRMED" && r.aggregateVersion === 1);
    Object.assign(rec.kpis, { expectedLogicalEvents: 2 * n, uniqueLogicalEvents: 4 * n, inboxRows: (x.inbox1?.rows ?? 0) + (x.inbox2?.rows ?? 0), businessEffects: (x.eff1?.intents ?? 0) + (x.eff2?.intents ?? 0), dltRecords: x.dlt?.length ?? null, missingEvents: x.after ? 4 * n - ((d("processed") ?? 0) + (d("dlt") ?? 0)) : null });
    rec.latencyMs.semantics = "no latency measured in this experiment";
    rec.series.push({ name: "recordsByOutcome", unit: "records", points: x.after ? [[new Date(x.after.at).toISOString(), d("processed")], [new Date(x.after.at).toISOString(), d("invalid")], [new Date(x.after.at).toISOString(), d("dlt")]] : [], source: "notification-service counters delta (processed, invalid, dlt in this order, same time)" });
    eov(ctx, "PER_VERSION", `v1 ${n} applied, v2 ${n} applied, v99 ${n} dead-lettered, missing field ${n} dead-lettered`, `v1 inbox ${x.inbox1?.rows}, v2 inbox ${x.inbox2?.rows}, v99 inbox ${x.inbox99?.rows} / DLT ${v99Dlt.length}, missing inbox ${x.inboxMissing?.rows} / DLT ${missDlt.length}`);
    eov(ctx, "COUNTERS", `processed +${2 * n}, invalid +${2 * n}, dlt +${2 * n}, failed +0`, `processed +${d("processed")}, invalid +${d("invalid")}, dlt +${d("dlt")}, failed +${d("failed")}`);
    eov(ctx, "DLT_CLASSES", "UnsupportedSchemaException for v99, InvalidEventException for the others", `v99: ${[...new Set(v99Dlt.map((r) => r.exceptionClass))].join(",") || "none"}; missing field: ${[...new Set(missDlt.map((r) => r.exceptionClass))].join(",") || "none"}`);
    rec.trace.push({ label: "versions", eventId: null, notes: `missing required fields cycled: ${[...new Set(x.missingField ?? [])].join(", ")}`, stages: [stage("kafka_record", x.producedAt ?? null, "lab: produce call returned (lab-host clock)")] });
    ctx.ed.summary = `${n} per kind: v1 applied ${x.inbox1?.rows}, v2 (additive) applied ${x.inbox2?.rows}, v99 dead-lettered ${v99Dlt.length} (${[...new Set(v99Dlt.map((r) => r.exceptionClass))].join(",")}), missing field dead-lettered ${missDlt.length} (${[...new Set(missDlt.map((r) => r.exceptionClass))].join(",")}); counters processed +${d("processed")}, invalid +${d("invalid")}, dlt +${d("dlt")}`;
    const incomplete = !x.after || !x.dlt;
    return [
      I("V1_CONSUMED", "Schema v1 records are consumed with the correct effect", `${n} inbox rows, ${n} intents, ${n} CONFIRMED projections at version 1`, `inbox ${x.inbox1?.rows}, intents ${x.eff1?.intents}, projections ${x.proj1?.length}`, verdict(x.inbox1?.rows === n && x.eff1?.intents === n && proj(x.proj1 ?? []), incomplete), SRC.notifdb),
      I("V2_ADDITIVE_CONSUMED", "Additive v2 records (unknown fields) are consumed with the correct effect", `${n} inbox rows, ${n} intents, ${n} CONFIRMED projections at version 1`, `inbox ${x.inbox2?.rows}, intents ${x.eff2?.intents}, projections ${x.proj2?.length}`, verdict(x.inbox2?.rows === n && x.eff2?.intents === n && proj(x.proj2 ?? []), incomplete), SRC.notifdb),
      I("V99_TO_DLT", "Unsupported version 99 fails safely into the DLT", `${n} DLT records with UnsupportedSchemaException, original bytes, no inbox row`, `${v99Dlt.length} DLT record(s), classes ${[...new Set(v99Dlt.map((r) => r.exceptionClass))].join(",") || "none"}, bytes ${same(v99Dlt, x.v99 ?? []) ? "identical" : "DIFFER"}; inbox rows ${x.inbox99?.rows}`, verdict(v99Dlt.length === n && v99Dlt.every((r) => r.exceptionClass === "UnsupportedSchemaException") && same(v99Dlt, x.v99 ?? []) && x.inbox99?.rows === 0, incomplete), `${SRC.kafka}; ${SRC.notifdb}`),
      I("MISSING_FIELD_TO_DLT", "A missing required field fails safely into the DLT", `${n} DLT records with InvalidEventException, original bytes, no inbox row`, `${missDlt.length} DLT record(s) of ${missingKeys} with a key, classes ${[...new Set(missDlt.map((r) => r.exceptionClass))].join(",") || "none"}; inbox rows ${x.inboxMissing?.rows}`, verdict(missDlt.length === n && missDlt.every((r) => r.exceptionClass === "InvalidEventException") && same(missDlt, x.missing ?? []) && x.inboxMissing?.rows === 0, incomplete), `${SRC.kafka}; ${SRC.notifdb}`),
      I("COUNTS_OBSERVABLE", "The per-version outcome is observable", `processed +${2 * n}, invalid +${2 * n}, dlt +${2 * n}, failed +0, group lag 0`, `processed +${d("processed")}, invalid +${d("invalid")}, dlt +${d("dlt")}, failed +${d("failed")}, lag ${x.lag?.total ?? "n/a"} (no per-version counter exists: versions derived from the produced ids, the inbox and the DLT)`, verdict(d("processed") === 2 * n && d("invalid") === 2 * n && d("dlt") === 2 * n && d("failed") === 0 && x.lag?.total === 0, incomplete || !x.lag), `${SRC.notif}; ${SRC.kafka}`),
    ];
  },
};
