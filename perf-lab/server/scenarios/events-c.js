// E05, E06, E07: consumer crash before commit, consumer crash after commit before ack, consumer outage and backlog.
// Fault injection is limited to the allowlisted modules: the notification-service lab endpoint (arm a crash) and the
// container control of notification-service (stop / start). Everything is restored in a `finally`.
import { randomUUID } from "node:crypto";
import { num } from "../lib/params.js";
import { stage, until } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { recordComponent } from "../lib/events/preflight.js";
import { envelope, toRecord } from "../lib/events/envelope.js";
import { faultEntry, groupLag, peakOf, restoreStack, waitNotifReady } from "../lib/events/fault.js";
import { chunk } from "../lib/events/pgx.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, REG_TOPIC } from "./events-common.js";

const common = { kind: "events", group: "events" };
const NOTIF = "notification-service";
const HARD_DEADLINE_MS = 560_000;

// ---------------------------------------------------------------------------------------------- shared crash flow
/** The whole E05 / E06 observation; `mode` decides what is expected at each step. */
async function crashRun(ctx, mode) {
  const x = ctx.ed.crash = { mode, snapshots: [] };
  const { notif, compose, pgx, kafka } = ctx.ed, rec = ctx.ed.rec;
  const deadline = Date.now() + HARD_DEADLINE_MS;
  const vm = (localMs) => (ctx.ed.clock ? localMs + ctx.ed.clock.offsetMs : null);   // lab clock -> Docker VM clock

  x.s0 = (await notif.state()).json;
  x.insp0 = await compose.inspect(NOTIF);
  if (!x.insp0 || x.insp0.status !== "running") ctx.gap(`notification-service was not running at the start (${x.insp0?.status ?? "unreadable"})`);
  x.groupEventId = randomUUID();
  x.env = envelope({ groupEventId: x.groupEventId, participantRef: "lab-crash" });
  x.eventId = x.env.eventId;
  x.startMs = Date.now();

  const arm = await notif.faults(mode, 1);
  if (arm.status !== 200) throw new Error(`the fault could not be armed (HTTP ${arm.status})`);
  x.armedAt = Date.now();
  const fe = faultEntry(rec, { component: "consumer", action: `${mode}: the consumer process halts with exit status 137 ${mode === "CRASH_BEFORE_COMMIT" ? "after the effect statements, before the database commit" : "after the database commit, before the Kafka acknowledgment"}`, mechanism: "POST /internal/perf-lab/events/faults on notification-service (FaultInjector, Runtime.halt(137)); the fault applies to the first record that reaches its hook and is not persisted" });
  ctx.tl(`fault ${mode} armed; publishing one synthetic registration event (${x.eventId.slice(0, 8)})`);
  await kafka.produce(REG_TOPIC, [toRecord(x.env)]);
  x.producedAt = Date.now();

  // 1. The crash: the lab endpoint stops answering or Docker reports a restart / exit.
  ctx.progress("RUNNING", 1, 5, "Waiting for the injected crash");
  const down = await until(async () => {
    const [st, ins] = await Promise.all([notif.state(2500), compose.inspect(NOTIF)]);
    if (st.status === 0 || (ins && x.insp0 && (ins.restartCount > x.insp0.restartCount || ins.status !== "running"))) return { st, ins };
    return null;
  }, { timeoutMs: 90_000, everyMs: 100, signal: ctx.signal });
  if (!down) { ctx.gap("the injected crash was not observed within 90 s (the consumer kept answering and Docker saw no restart)"); return; }
  const dv = down.value;
  x.detectedAt = Date.now();
  x.detectInspect = dv.ins; x.detectEndpointStatus = dv.st.status;
  recordComponent(rec, "consumer", "stopped", `docker inspect: ${dv.ins?.status}${dv.ins?.status === "running" ? "" : `, exit code ${dv.ins?.exitCode}`}; lab endpoint /state: ${dv.st.status === 0 ? "connection refused" : `HTTP ${dv.st.status}`}`);
  ctx.tl(`crash observed ${x.detectedAt - x.producedAt} ms after the record was produced (endpoint ${dv.st.status === 0 ? "unreachable" : dv.st.status}, container ${dv.ins?.status})`);

  // 2. State "after the crash, before the restart has redelivered anything": the consumer is down, read PostgreSQL now.
  const snapshot = async (label) => {
    const t = Date.now();
    const s1 = await notif.state(2000);
    const inbox = await pgx.inboxByEventIds([x.eventId]);
    const effects = await pgx.effectsByEventIds([x.eventId]);
    const projection = await pgx.projectionByGroupEvent(x.groupEventId);
    const s2 = await notif.state(2000);
    const ins = await compose.inspect(NOTIF);
    const snap = { label, atMs: t, endedMs: Date.now(), serviceAnswered: s1.status !== 0 || s2.status !== 0, containerStatus: ins?.status ?? null, restartCount: ins?.restartCount ?? null, inboxRows: inbox.rows, intents: effects.intents, projections: projection.length };
    x.snapshots.push(snap);
    return snap;
  };
  await snapshot("first read after the crash was observed");
  // The restart is quick on a calm machine (the endpoint answers again about 5 s after the crash), so the window is sampled
  // every ~0.5 s while the lab endpoint is unreachable; a read taken after the endpoint answered again is kept but not counted.
  for (let i = 0; i < 30 && !ctx.stopped && Date.now() < deadline; i++) {
    await sleep(400, ctx.signal);
    const s = await snapshot(`still down (+${((Date.now() - x.detectedAt) / 1000).toFixed(1)} s)`);
    if (s.serviceAnswered) break;
  }
  try { const d = await kafka.describeGroup("notification-service"); x.lagWhileDown = groupLag(d.rows, REG_TOPIC); x.lagWhileDownAt = Date.now(); } catch { ctx.gap("the consumer group lag could not be read while the consumer was down"); }

  // 3. The restart and what the redelivery does.
  ctx.progress("RUNNING", 3, 5, "Waiting for the restart and the redelivery");
  x.ready = await waitNotifReady(ctx, { timeoutMs: Math.max(30_000, deadline - Date.now()) });
  if (x.ready.ok) { recordComponent(rec, "consumer", "recovered", "lab endpoint /state answers, listener RUNNING, consumer group member present (kafka-consumer-groups)"); fe.recovered(); }
  x.insp1 = await compose.inspect(NOTIF);
  if (mode === "CRASH_BEFORE_COMMIT") {
    const eff = await until(async () => { const r = await pgx.inboxByGroupEvent(x.groupEventId); return r.length ? r : null; }, { timeoutMs: Math.max(20_000, deadline - Date.now()), everyMs: 400, signal: ctx.signal });
    x.effect = eff ? { observedAt: Date.now(), row: eff.value[0] } : null;
    if (!eff) ctx.gap("the event was not applied within the bound after the restart");
  } else {
    const dup = await until(async () => { const s = await notif.state(3000); return s.status === 200 && (s.json?.counters?.duplicate ?? 0) >= 1 ? s.json : null; }, { timeoutMs: Math.max(20_000, deadline - Date.now()), everyMs: 300, signal: ctx.signal });
    x.duplicate = dup ? { observedAt: Date.now(), state: dup.value } : null;
    if (!dup) ctx.gap("the redelivery (duplicate counter +1) was not observed within the bound after the restart");
  }
  await sleep(3000, ctx.signal);
  x.sAfter = (await notif.state()).json;
  x.inboxFinal = await pgx.inboxByGroupEvent(x.groupEventId);
  x.effectsFinal = await pgx.effectsByEventIds([x.eventId]);
  x.projectionFinal = await pgx.projectionByGroupEvent(x.groupEventId);
  try { const d = await kafka.describeGroup("notification-service"); x.lagFinal = groupLag(d.rows, REG_TOPIC); } catch { ctx.gap("the final consumer group lag could not be read"); }

  // 4. Processing continues: a following valid event is applied.
  ctx.progress("RUNNING", 4, 5, "A following event");
  x.followGroup = randomUUID();
  x.follow = envelope({ groupEventId: x.followGroup, participantRef: "lab-crash-follow" });
  await kafka.produce(REG_TOPIC, [toRecord(x.follow)]);
  const f = await until(async () => { const r = await pgx.inboxByGroupEvent(x.followGroup); return r.length ? r : null; }, { timeoutMs: 90_000, everyMs: 500, signal: ctx.signal });
  x.followRow = f?.value?.[0] ?? null;
  x.followEffects = await pgx.effectsByEventIds([x.follow.eventId]);

  // 5. The daemon's own record of how the old process died.
  x.dieEvents = await compose.dieEvents(NOTIF, x.armedAt).catch(() => null);
  const die = (x.dieEvents ?? []).filter((e) => e.exitCode === 137).sort((a, b) => a.atMs - b.atMs)[0] ?? null;
  x.crashVmMs = die?.atMs ?? x.insp1?.finishedAtMs ?? x.detectInspect?.finishedAtMs ?? null;
  x.crashSource = die ? "docker events (die, exitCode 137)" : x.crashVmMs ? "docker inspect State.FinishedAt" : null;
  ctx.progress("RUNNING", 5, 5, "Done");
}

function crashInvariants(ctx, mode) {
  const x = ctx.ed.crash ?? {}, rec = ctx.ed.rec;
  const before = mode === "CRASH_BEFORE_COMMIT";
  const vm = (localMs) => (ctx.ed.clock && localMs ? localMs + ctx.ed.clock.offsetMs : null);
  const valid = (x.snapshots ?? []).filter((s) => !s.serviceAnswered);
  const crashed = (x.dieEvents ?? []).some((e) => e.exitCode === 137) || x.detectInspect?.exitCode === 137;
  const restarted = x.insp1 && x.insp0 && x.insp1.restartCount > x.insp0.restartCount;
  const eov1 = (id, e, o) => eov(ctx, id, e, o);
  const crashToEffectMs = before && x.effect?.row?.processedAtMs && x.crashVmMs ? x.effect.row.processedAtMs - x.crashVmMs : null;
  const dupVm = !before && x.duplicate ? vm(x.duplicate.observedAt) : null;
  const crashToRedeliveryMs = dupVm && x.crashVmMs ? dupVm - x.crashVmMs : null;
  const restartMs = x.insp1?.startedAtMs && x.crashVmMs ? x.insp1.startedAtMs - x.crashVmMs : null;
  const readyMs = x.ready?.readyAtMs ? (vm(x.ready.readyAtMs) ?? 0) - (x.crashVmMs ?? 0) : null;
  const firstAnswerMs = x.ready?.firstAnswerAtMs && x.crashVmMs ? vm(x.ready.firstAnswerAtMs) - x.crashVmMs : null;
  Object.assign(rec.kpis, { expectedLogicalEvents: 2, inboxRows: (x.inboxFinal?.length ?? 0) + (x.followRow ? 1 : 0), businessEffects: (x.effectsFinal?.intents ?? 0) + (x.followEffects?.intents ?? 0), duplicateDeliveries: x.sAfter?.counters?.duplicate ?? null, dltRecords: x.sAfter?.counters?.dlt ?? null, recoverySeconds: (before ? crashToEffectMs : crashToRedeliveryMs) !== null ? Math.round((before ? crashToEffectMs : crashToRedeliveryMs) / 100) / 10 : null });
  rec.latencyMs.semantics = before
    ? "crash-to-effect = inbox_events.processed_at of the redelivered event (database clock) minus the container's death time (docker events 'die' or State.FinishedAt, the Docker daemon's clock); both run on the Docker VM clock, so no lab-host clock is involved. Restart and readiness figures are lab-host observations converted by the measured clock offset (+-1 s polling)."
    : "crash-to-redelivery = the lab's first observation (polled every 300 ms, converted to the VM clock by the measured clock offset) of the duplicate counter +1 on the restarted process minus the container's death time (docker events 'die'); an upper bound with about +-0.5 s resolution.";
  const at0 = x.crashVmMs ?? null;
  const tp = (ms, label) => (at0 !== null && ms !== null && ms !== undefined ? [new Date(at0 + ms).toISOString(), Math.round(ms / 100) / 10, label] : null);
  rec.series.push({ name: "secondsSinceCrash", unit: "s", points: [tp(restartMs, "container restarted (State.StartedAt)"), tp(firstAnswerMs, "lab endpoint answers"), tp(readyMs, "listener running and group member present"), tp(before ? crashToEffectMs : crashToRedeliveryMs, before ? "effect committed (inbox processed_at)" : "duplicate counter +1 observed")].filter(Boolean), source: "docker events / inspect, lab endpoint polling, inbox_events.processed_at; point = [Docker VM clock time, seconds since the crash, what happened]" });
  rec.trace.push({ label: before ? "event lost in the crash window (applied after the restart)" : "event committed, acknowledgment lost", eventId: x.eventId ?? null, notes: before ? "crash before commit: nothing may exist until the redelivery" : "crash after commit: the effect exists, the offset was never committed", stages: [
    stage("kafka_record", x.producedAt ?? null, "lab: produce call returned (lab-host clock)"),
    stage("inbox_tx", x.inboxFinal?.[0]?.receivedAtMs ?? null, "inbox_events.received_at"),
    stage("effect_committed", x.inboxFinal?.[0]?.processedAtMs ?? null, "inbox_events.processed_at"),
    stage("duplicate_rejected", dupVm, "counter delta (restarted process: duplicate = 1)", before ? "" : "duplicate counter observed by the lab endpoint poll")] });
  const fmtSnap = (s) => `${s.label}: container ${s.containerStatus}, endpoint ${s.serviceAnswered ? "answered" : "unreachable"}, inbox ${s.inboxRows}, intents ${s.intents}, projections ${s.projections}`;
  const snapText = (list) => (list.length ? `${list.length} read(s) with the lab endpoint unreachable, ${((list.at(-1).atMs - list[0].atMs) / 1000).toFixed(1)} s apart; first: ${fmtSnap(list[0])}${list.length > 1 ? `; last: ${fmtSnap(list.at(-1))}` : ""}` : "no read taken while the consumer was down");
  eov1("EXIT_CODE", "137 (abrupt halt)", `${(x.dieEvents ?? []).map((e) => e.exitCode).join(",") || "no die event"}; inspect at detection: ${x.detectInspect?.status} exit ${x.detectInspect?.exitCode}; restart count ${x.insp0?.restartCount} -> ${x.insp1?.restartCount}`);
  eov1("STATE_WHILE_DOWN", before ? "no inbox row, no intent, no projection while the consumer is down" : "inbox row, intent and projection already committed while the consumer is down", snapText(valid));
  eov1("AFTER_RESTART", before ? "exactly one inbox row, one intent, one projection; processed 1, duplicate 0" : "still one inbox row, one intent, one projection; duplicate counter 1, processed 0", `inbox ${x.inboxFinal?.length}, intents ${x.effectsFinal?.intents}, projections ${x.projectionFinal?.length}; restarted-process counters ${JSON.stringify(x.sAfter?.counters ?? null)}`);
  eov1("GROUP_LAG", "lag >= 1 while down (before) / 0 after the redelivery", `while down ${x.lagWhileDown?.total ?? "n/a"}; after ${x.lagFinal?.total ?? "n/a"}`);
  ctx.ed.summary = `${before ? "crash before commit" : "crash after commit"}: exit ${(x.dieEvents ?? []).map((e) => e.exitCode).join(",") || "?"}; while down ${valid.length} valid snapshot(s): inbox ${valid.map((s) => s.inboxRows).join("/")}; after restart inbox ${x.inboxFinal?.length}, intents ${x.effectsFinal?.intents}, counters ${JSON.stringify(x.sAfter?.counters ?? null)}; ${before ? `crash-to-effect ${crashToEffectMs !== null ? (crashToEffectMs / 1000).toFixed(1) + " s" : "n/a"}` : `crash-to-redelivery ${crashToRedeliveryMs !== null ? (crashToRedeliveryMs / 1000).toFixed(1) + " s" : "n/a"}`}; restart ${restartMs !== null ? (restartMs / 1000).toFixed(1) + " s" : "n/a"}; ready ${readyMs !== null ? (readyMs / 1000).toFixed(1) + " s" : "n/a"}`;
  const incomplete = !x.detectedAt;
  const effectsOne = x.inboxFinal?.length === 1 && x.effectsFinal?.intents === 1 && x.effectsFinal?.distinctIntents === 1 && x.projectionFinal?.length === 1 && x.projectionFinal[0].status === "CONFIRMED" && x.projectionFinal[0].aggregateVersion === 1;
  const common1 = [
    I("CONSUMER_CRASHED", "The consumer process really died with exit status 137", "exit code 137 observed (docker events die or inspect) and the restart count +1", `die events [${(x.dieEvents ?? []).map((e) => e.exitCode).join(", ")}]; inspect at detection: ${x.detectInspect?.status ?? "n/a"} exit ${x.detectInspect?.exitCode ?? "n/a"}; restart count ${x.insp0?.restartCount} -> ${x.insp1?.restartCount}`, verdict(crashed && Boolean(restarted), incomplete), "Docker daemon (docker events, docker inspect), notification-service lab endpoint"),
  ];
  const processing = I("PROCESSING_CONTINUES", "Processing continues for a following event", "the next valid event gets exactly one inbox row and one intent", `inbox row ${x.followRow ? "present" : "missing"}, intents ${x.followEffects?.intents}`, verdict(Boolean(x.followRow) && x.followEffects?.intents === 1, incomplete), SRC.notifdb);
  if (before) return [...common1,
    I("NO_EFFECT_BEFORE_REDELIVERY", "No inbox row and no effect existed after the crash and before the redelivery", "inbox 0, intents 0, projections 0 in every read taken while the consumer was down", snapText(valid), valid.length ? verdict(valid.every((s) => s.inboxRows === 0 && s.intents === 0 && s.projections === 0)) : "INCONCLUSIVE", SRC.notifdb),
    I("EVENT_RECOVERABLE", "The event stayed recoverable on Kafka", "consumer group lag >= 1 while the consumer was down (the offset was not committed)", `lag while down ${x.lagWhileDown?.total ?? "n/a"} (read ${x.lagWhileDownAt ? Math.round((x.lagWhileDownAt - x.detectedAt) / 100) / 10 : "?"} s after the crash was observed)`, x.lagWhileDown ? verdict(x.lagWhileDown.total >= 1) : "INCONCLUSIVE", SRC.kafka),
    I("EXACTLY_ONE_EFFECT_AFTER_RESTART", "After the restart exactly one effect appears", "inbox 1, intent 1, projection 1 (CONFIRMED v1); the restarted process counted processed 1 and duplicate 0", `inbox ${x.inboxFinal?.length}, intents ${x.effectsFinal?.intents} (${x.effectsFinal?.distinctIntents} distinct), projections ${x.projectionFinal?.length}; counters ${JSON.stringify(x.sAfter?.counters ?? null)}`, verdict(effectsOne && x.sAfter?.counters?.processed === 1 && x.sAfter?.counters?.duplicate === 0, incomplete || !x.effect), `${SRC.notifdb}; ${SRC.notif}`),
    I("RECOVERY_TIME_MEASURED", "Crash-to-effect recovery time was measured", "a number from two Docker-VM-clock sources", crashToEffectMs !== null ? `${(crashToEffectMs / 1000).toFixed(2)} s (crash ${x.crashSource}); container restarted ${restartMs !== null ? (restartMs / 1000).toFixed(1) : "n/a"} s after the crash; endpoint answered ${firstAnswerMs !== null ? (firstAnswerMs / 1000).toFixed(1) : "n/a"} s; ready ${readyMs !== null ? (readyMs / 1000).toFixed(1) : "n/a"} s` : "not measured", crashToEffectMs !== null && crashToEffectMs > 0 ? "PASS" : "INCONCLUSIVE", "inbox_events.processed_at, docker events"),
    processing];
  return [...common1,
    I("EFFECT_COMMITTED_BEFORE_CRASH", "The effect was committed before the crash", "inbox 1, intent 1, projection 1 in every read taken while the consumer was down", snapText(valid), valid.length ? verdict(valid.every((s) => s.inboxRows === 1 && s.intents === 1 && s.projections === 1)) : "INCONCLUSIVE", SRC.notifdb),
    I("REDELIVERED_AS_DUPLICATE", "The event was delivered again after the restart and recorded as a duplicate", "the restarted process counts duplicate 1 and processed 0", `counters of the restarted process: ${JSON.stringify(x.sAfter?.counters ?? null)}; first observed ${x.duplicate ? "yes" : "no"}`, verdict(x.sAfter?.counters?.duplicate === 1 && x.sAfter?.counters?.processed === 0, incomplete || !x.duplicate), SRC.notif),
    I("STILL_ONE_EFFECT", "Still exactly one inbox row and one effect", "inbox 1, intent 1, projection 1", `inbox ${x.inboxFinal?.length}, intents ${x.effectsFinal?.intents} (${x.effectsFinal?.distinctIntents} distinct), projections ${x.projectionFinal?.length}`, verdict(effectsOne, incomplete || !x.inboxFinal), SRC.notifdb),
    I("OFFSET_COMMITTED_AFTER_REDELIVERY", "The offset is committed after the redelivery", "consumer group lag 0", `lag while down ${x.lagWhileDown?.total ?? "n/a"}; after ${x.lagFinal?.total ?? "n/a"}`, x.lagFinal ? verdict(x.lagFinal.total === 0 && (x.lagWhileDown?.total ?? 1) >= 1) : "INCONCLUSIVE", SRC.kafka),
    I("REDELIVERY_TIME_MEASURED", "Crash-to-redelivery time was measured", "a number", crashToRedeliveryMs !== null ? `${(crashToRedeliveryMs / 1000).toFixed(2)} s (crash ${x.crashSource}); container restarted ${restartMs !== null ? (restartMs / 1000).toFixed(1) : "n/a"} s after the crash; endpoint answered ${firstAnswerMs !== null ? (firstAnswerMs / 1000).toFixed(1) : "n/a"} s; ready ${readyMs !== null ? (readyMs / 1000).toFixed(1) : "n/a"} s` : "not measured", crashToRedeliveryMs !== null && crashToRedeliveryMs > 0 ? "PASS" : "INCONCLUSIVE", "docker events, lab endpoint polling"),
    processing];
}

const crashCommon = {
  ...common, dashboard: "outbox", needs: ["kafka", "notif"], streaming: ["notif-consumer"], pipelines: ["domain-outbox"], highlight: ["kafka", "consumer", "inbox"],
  params: [], presetSets: [],
  sourceFiles: [FILES.notifListener, FILES.notifLab, "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/lab/FaultInjector.java", "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/InboxEventProcessor.java"],
  tests: [TESTS.notif],
  async prepare(ctx) { ctx.onCleanup(async () => { const n = await restoreStack(ctx); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); }); ctx.ed.crash = {}; },
  async warmup(ctx) { const s = await ctx.ed.notif.state(); ctx.ed.crash.warm = s.json; },
};

// ---------------------------------------------------------------------------------------------- E05
export const E05 = {
  ...crashCommon, id: "E05", key: "consumer-crash-before-commit", title: "Consumer crash before commit",
  faults: [{ component: "consumer", action: "CRASH_BEFORE_COMMIT: Runtime.halt(137) after the effect statements, before the database commit", mechanism: "POST /internal/perf-lab/events/faults on notification-service; the container really exits with 137 and Docker restarts it (restart: on-failure)" }],
  summary: "The consumer process is killed (exit status 137) inside its database transaction, after the effect statements and before the commit. Nothing may exist for the event while the consumer is down; the offset was never committed, so after the restart the event is applied exactly once.",
  architecture: "The listener processes a record inside one database transaction (inbox row + projection + notification intent) and acknowledges the Kafka offset only after the commit. A process that dies before the commit leaves PostgreSQL untouched (the transaction is rolled back by the server when the connection drops) and the offset uncommitted, so Kafka redelivers the record to the next instance and the inbox then applies it. The experiment arms CRASH_BEFORE_COMMIT through the notification-service lab endpoint, produces one SYNTHETIC valid registration event with the allowlisted Kafka producer (so the lab owns the id), and observes: the container exit (docker events die and docker inspect), the database state while the consumer is down (read-only SQL right after the crash was observed, repeated every 2.5 s, valid only while the lab endpoint is unreachable), the consumer group lag, and the state after the restart. A following event proves that processing continues.",
  concepts: ["abrupt process death", "transaction rollback", "offset committed after the effect", "at-least-once redelivery", "inbox idempotency"],
  invariants: meta([
    ["CONSUMER_CRASHED", "The consumer process really died with exit status 137", "exit code 137 and restart count +1"],
    ["NO_EFFECT_BEFORE_REDELIVERY", "No inbox row and no effect after the crash, before the redelivery", "inbox 0, intents 0, projections 0 while the consumer is down"],
    ["EVENT_RECOVERABLE", "The event stayed recoverable on Kafka", "group lag >= 1 while down"],
    ["EXACTLY_ONE_EFFECT_AFTER_RESTART", "After the restart exactly one effect appears", "inbox 1, intent 1, projection 1; processed 1, duplicate 0"],
    ["RECOVERY_TIME_MEASURED", "Crash-to-effect recovery time was measured", "a number"],
    ["PROCESSING_CONTINUES", "Processing continues for a following event", "one more inbox row and intent"],
  ]),
  limitations: [...EVENT_LIMITATIONS, "The crash is a Runtime.halt(137) inside the application (the same observable result as kill -9: no shutdown hooks, no flush), triggered by a lab endpoint; it is not a host power loss or a kernel OOM kill.", "The state 'after the crash, before the redelivery' is read from PostgreSQL while the consumer is unreachable (the lab endpoint refuses connections); a read is accepted as valid only when the endpoint did not answer before and after it. The restart takes tens of seconds on this machine, which is what makes the window observable.", "Recovery time includes the Docker restart, the JVM and Spring start-up, the consumer group rebalance and the 10 s session timeout of the dead member (notification.kafka session.timeout.ms); it characterises this stack, not Kafka.", "Counters of the notification-service are per process: after the restart they start at 0, which is why 'processed 1, duplicate 0' is evidence that the event was applied once by the new process and not redelivered after a commit."],
  async run(ctx) { await crashRun(ctx, "CRASH_BEFORE_COMMIT"); },
  async invariantsFor(ctx) { return crashInvariants(ctx, "CRASH_BEFORE_COMMIT"); },
};

// ---------------------------------------------------------------------------------------------- E06
export const E06 = {
  ...crashCommon, id: "E06", key: "consumer-crash-after-commit", title: "Consumer crash after commit, before ack",
  faults: [{ component: "consumer", action: "CRASH_AFTER_COMMIT: Runtime.halt(137) after the database commit, before the Kafka acknowledgment", mechanism: "POST /internal/perf-lab/events/faults on notification-service; the container really exits with 137 and Docker restarts it (restart: on-failure)" }],
  summary: "The consumer process is killed (exit status 137) after its database transaction committed and before the Kafka offset was acknowledged. The effect must already exist while the consumer is down; after the restart the event is delivered again, recognised as a duplicate by the inbox, and there is still exactly one effect.",
  architecture: "Acknowledging after the commit gives at-least-once delivery: a crash between the two loses only the acknowledgment. The next instance is handed the same record again; INSERT ... ON CONFLICT DO NOTHING on the inbox primary key returns zero rows, the processor skips the effect and counts a duplicate, and the offset is then committed. The experiment arms CRASH_AFTER_COMMIT, produces one SYNTHETIC valid registration event, proves with read-only SQL while the consumer is down that the effect was committed BEFORE the crash, then observes the redelivery on the restarted process (duplicate counter +1, processed 0), one inbox row and one effect at the end, the group lag back to 0, and a following event.",
  concepts: ["crash between commit and acknowledgment", "at-least-once redelivery", "inbox duplicate recognition", "effectively-once effect"],
  invariants: meta([
    ["CONSUMER_CRASHED", "The consumer process really died with exit status 137", "exit code 137 and restart count +1"],
    ["EFFECT_COMMITTED_BEFORE_CRASH", "The effect was committed before the crash", "inbox 1, intent 1, projection 1 while the consumer is down"],
    ["REDELIVERED_AS_DUPLICATE", "Delivered again and recorded as a duplicate", "duplicate 1, processed 0 on the restarted process"],
    ["STILL_ONE_EFFECT", "Still exactly one inbox row and one effect", "inbox 1, intent 1, projection 1"],
    ["OFFSET_COMMITTED_AFTER_REDELIVERY", "The offset is committed after the redelivery", "group lag 0"],
    ["REDELIVERY_TIME_MEASURED", "Crash-to-redelivery time was measured", "a number"],
    ["PROCESSING_CONTINUES", "Processing continues for a following event", "one more inbox row and intent"],
  ]),
  limitations: [...EVENT_LIMITATIONS, "The crash is a Runtime.halt(137) inside the application, triggered by a lab endpoint; not a host power loss.", "The redelivery time is the lab's first observation of the duplicate counter (polled every 300 ms on the restarted process): an upper bound with about +-0.5 s resolution, converted to the Docker VM clock by the measured clock offset.", "Counters are per process and start at 0 after the restart, so 'duplicate 1, processed 0' on the new process proves a redelivery of an event that was already committed by the old process.", "Redelivery needs the dead member's session (10 s) to expire; the time therefore includes the session timeout, the restart and the rebalance."],
  async run(ctx) { await crashRun(ctx, "CRASH_AFTER_COMMIT"); },
  async invariantsFor(ctx) { return crashInvariants(ctx, "CRASH_AFTER_COMMIT"); },
};

// ---------------------------------------------------------------------------------------------- E07
export const E07 = {
  ...common, id: "E07", key: "consumer-outage-backlog", title: "Consumer outage and backlog drain", dashboard: "kafka", needs: ["kafka", "connect", "notif"], streaming: ["outbox-cdc", "notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["postgres", "debezium", "kafka", "consumer", "inbox"],
  faults: [{ component: "consumer", action: "stop notification-service (graceful) while N events are produced, then start it", mechanism: "allowlisted docker stop / start of the notification-service container" }],
  summary: "notification-service is stopped, N valid domain events accumulate on events.Registration (the first events through the real registration API and outbox, the rest produced by the lab), the consumer group lag is sampled, then the service is started: the backlog must drain with every effect present exactly once.",
  architecture: "Kafka decouples the producer side from the consumer: while the consumer is down, Debezium keeps delivering outbox events and the topic simply grows; the consumer group's lag (log end offset minus committed offset) is the backlog. After the restart the consumer resumes from its committed offsets and works the backlog off; the inbox guarantees that every logical event produces one effect even if some records were delivered more than once. The experiment stops the container with the allowlisted container control (graceful, so no offset is lost), runs a few real registrations (real outbox path: PostgreSQL commit, WAL, Debezium, Kafka), produces the rest of the N events as SYNTHETIC envelopes through the allowlisted producer (valid registration envelopes the consumer accepts), samples the group lag over time (kafka-consumer-groups and the broker-side Prometheus gauge), restarts the consumer, and verifies from PostgreSQL that all N logical events have exactly one inbox row and one effect.",
  concepts: ["consumer lag", "backlog", "decoupling by a durable log", "drain throughput", "no loss, no duplicate effect"],
  params: [num("events", "Domain events N", 200, 10, 2000, { unit: "events", presets: [50, 200, 1000] }), num("realRegistrations", "of which real registrations", 20, 0, 50, { unit: "users" }), num("holdSec", "Hold with the consumer down after the last event", 15, 5, 90, { unit: "s" })],
  presetSets: [{ label: "200 events", params: { events: 200, realRegistrations: 20, holdSec: 15 } }, { label: "1000 events", params: { events: 1000, realRegistrations: 20, holdSec: 20 } }, { label: "quick (50)", params: { events: 50, realRegistrations: 10, holdSec: 8 } }],
  crossCheck: (v) => (v.realRegistrations > v.events ? ["realRegistrations must not exceed events"] : []),
  invariants: meta([
    ["CONSUMER_STOPPED", "The consumer was really down", "container exited and the lab endpoint unreachable"],
    ["BACKLOG_GREW", "The backlog grew to at least N while the consumer was down", "peak group lag >= N"],
    ["NO_DOWNSTREAM_EFFECT_WHILE_DOWN", "No effect for the N events while the consumer was down", "0 inbox rows for the N event ids just before the restart"],
    ["BACKLOG_DRAINED_NO_LOSS", "The backlog drained and every effect is present", "inbox rows = N, intents = N, group lag 0"],
    ["NO_DUPLICATE_EFFECT", "No duplicate effect", "intents = distinct intents = N"],
    ["DRAIN_MEASURED", "Peak backlog, drain time and throughput were measured", "numbers"],
  ]),
  sourceFiles: [FILES.notifListener, FILES.recorder, FILES.outboxConnector, "Project/Backend/notification-service/src/main/java/com/jay/outdoor/notification/consumer/InboxEventProcessor.java"],
  tests: [TESTS.notif, TESTS.events],
  limitations: [...EVENT_LIMITATIONS, "Only the first `realRegistrations` events travel the real path (registration API, PostgreSQL commit, outbox, Debezium); the others are produced straight to events.Registration by the lab as valid synthetic envelopes (header x-lab-synthetic) because registering hundreds of Keycloak users would measure the Keycloak seeding, not the backlog. Their ids are fresh UUIDs and they use random group event ids.", "Group lag is sampled by a CLI JVM inside the broker container (one sample takes seconds on this machine), so a fast drain is seen in few samples; the processed-event counter of the consumer (polled every 500 ms) and the inbox timestamps are the finer evidence of the drain.", "Drain throughput is measured with concurrency 1 (the consumer's configured concurrency); it characterises this laptop and one consumer thread, not Kafka.", "A graceful stop (SIGTERM, 20 s) commits the offsets of everything already processed; an abrupt crash is E05 and E06."],
  async prepare(ctx) {
    ctx.onCleanup(async () => { const n = await restoreStack(ctx); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); });
    const R = ctx.params.realRegistrations;
    ctx.ed.e07 = {};
    if (R > 0) { await ctx.provisionUsers(R); ctx.ev1 = await ctx.edEvent("E07 backlog", R + 10, { waitFence: false }); }
  },
  async warmup(ctx) {
    const x = ctx.ed.e07, R = ctx.params.realRegistrations;
    if (R > 0) { await ctx.fetchParticipants(R); await ctx.client.warm(4); }
    x.regStart = await ctx.ed.kafka.endOffsets(REG_TOPIC);
    x.s0 = (await ctx.ed.notif.state()).json;
    x.m0 = await ctx.ed.notif.metrics();
    x.lag = { cli: [], prom: [], processed: [] };
  },
  async run(ctx) {
    const x = ctx.ed.e07, { notif, compose, pgx, kafka, prom } = ctx.ed, rec = ctx.ed.rec;
    const N = ctx.params.events, R = ctx.params.realRegistrations, S = N - R, ev = ctx.ev1;
    const deadline = Date.now() + HARD_DEADLINE_MS;
    const vm = (localMs) => (ctx.ed.clock ? localMs + ctx.ed.clock.offsetMs : null);
    x.logical = new Set();
    // baseline lag
    try { const d = await kafka.describeGroup("notification-service"); x.lagBefore = groupLag(d.rows, REG_TOPIC); } catch { ctx.gap("the group lag before the outage could not be read"); }

    // 1. stop the consumer
    ctx.progress("RUNNING", 0, 6, "Stopping notification-service");
    const fe = faultEntry(rec, { component: "consumer", action: "stop notification-service (graceful docker stop, 20 s)", mechanism: "allowlisted docker stop of the notification-service container" });
    x.stopCallAt = Date.now();
    const stop = await compose.act(NOTIF, "stop");
    if (!stop.ok) throw new Error("docker stop of notification-service failed");
    const dn = await until(async () => { const [st, ins] = await Promise.all([notif.state(2000), compose.inspect(NOTIF)]); return st.status === 0 && ins && ins.status !== "running" ? { st, ins } : null; }, { timeoutMs: 60_000, everyMs: 500, signal: ctx.signal });
    x.stopped = dn ? { at: Date.now(), inspect: dn.value.ins } : null;
    if (!dn) ctx.gap("the consumer was not observed down within 60 s of the stop");
    else { recordComponent(rec, "consumer", "stopped", `docker inspect: ${dn.value.ins.status} (exit ${dn.value.ins.exitCode}); lab endpoint /state: connection refused`); ctx.tl(`consumer down (container ${dn.value.ins.status}, exit ${dn.value.ins.exitCode}) ${x.stopped.at - x.stopCallAt} ms after the stop call`); }

    // 2. the lag sampler runs from here until the drain is over
    let sampling = true;
    const sampler = (async () => {
      while (sampling && !ctx.stopped) {
        try { const d = await kafka.describeGroup("notification-service"); x.lag.cli.push([new Date().toISOString(), groupLag(d.rows, REG_TOPIC).total]); } catch { /* a missed sample */ }
        const p = prom.scalar(await prom.instant("groupLagSum", "notification-service"));
        if (p !== null) x.lag.prom.push([new Date().toISOString(), p]);
        await sleep(2000, ctx.signal);
      }
    })();

    try {
      // 3. real registrations (the real outbox path)
      if (R > 0) {
        ctx.progress("RUNNING", 1, 6, `${R} real registrations (outbox path)`);
        let i = 0;
        for (const p of ctx.participants) { if (ctx.stopped) break; await ctx.join(p, ev, { track: false }); ctx.progress("RUNNING", ++i, R, "Real registrations"); }
        await ctx.resolveUncertain();
        const accepted = ctx.acceptedSet(ev).size;
        const ob = await until(async () => { const o = await pgx.outboxByGroupEvent(ev.id); return o.filter((r) => r.type === "RegistrationConfirmed").length >= accepted ? o : null; }, { timeoutMs: 90_000, everyMs: 1000, signal: ctx.signal });
        if (!ob) ctx.gap("the outbox rows of the real registrations were not all committed within 90 s");
        x.realOutbox = (ob?.value ?? await pgx.outboxByGroupEvent(ev.id)).filter((r) => r.type === "RegistrationConfirmed");
        for (const o of x.realOutbox) x.logical.add(o.id);
        const k = await until(async () => { const e = await kafka.endOffsets(REG_TOPIC); const grown = Object.keys(e).reduce((a, p) => a + (e[p] - (x.regStart[p] ?? 0)), 0); return grown >= x.realOutbox.length ? e : null; }, { timeoutMs: 90_000, everyMs: 2500, signal: ctx.signal });
        if (!k) ctx.gap("Debezium did not deliver every real outbox event to Kafka within 90 s");
        x.realDeliveredAt = k ? Date.now() : null;
      }
      // 4. synthetic events
      ctx.progress("RUNNING", 2, 6, `${S} synthetic events`);
      const synth = Array.from({ length: S }, () => envelope({ participantRef: "lab-backlog" }));
      for (const part of chunk(synth, 500)) { if (ctx.stopped) break; await kafka.produce(REG_TOPIC, part.map(toRecord)); }
      for (const e of synth) x.logical.add(e.eventId);
      x.producedAt = Date.now();
      ctx.tl(`${R} real + ${S} synthetic events are on Kafka while the consumer is down (${x.logical.size} logical ids)`);
      // 5. hold, then verify that nothing was applied
      const holdEnd = Date.now() + ctx.params.holdSec * 1000;
      while (Date.now() < holdEnd && !ctx.stopped) { ctx.progress("RUNNING", 3, 6, "Holding the outage"); await sleep(1000, ctx.signal); }
      const ids = [...x.logical];
      x.beforeStart = await pgx.inboxCount(ids);
      x.lagAtHold = (() => { const v = x.lag.cli.map((p) => p[1]); return v.length ? Math.max(...v) : null; })();
      // 6. start and drain
      ctx.progress("RUNNING", 4, 6, "Starting notification-service and draining");
      x.startCallAt = Date.now();
      const st = await compose.act(NOTIF, "start");
      if (!st.ok) throw new Error("docker start of notification-service failed");
      x.ready = await waitNotifReady(ctx, { timeoutMs: Math.max(30_000, deadline - Date.now()) });
      if (x.ready.ok) { recordComponent(rec, "consumer", "recovered", "lab endpoint /state answers, listener RUNNING, consumer group member present"); fe.recovered(); }
      x.insp1 = await compose.inspect(NOTIF);
      const start0 = Date.now();
      const drained = await until(async () => {
        const s = await notif.state(3000);
        if (s.status === 200) { const c = s.json.counters; x.lag.processed.push([new Date().toISOString(), c.processed + c.duplicate]); if (c.processed + c.duplicate >= N) return s.json; }
        return null;
      }, { timeoutMs: Math.max(30_000, deadline - Date.now()), everyMs: 500, signal: ctx.signal });
      x.drainedAt = drained ? Date.now() : null;
      x.sAfter = drained?.value ?? (await notif.state()).json;
      if (!drained) ctx.gap(`the consumer did not process ${N} records within the bound (${Math.round((Date.now() - start0) / 1000)} s after it was ready)`);
    } finally {
      sampling = false;
      await sampler;
    }
    // one more lag sample after the drain
    await sleep(2500, ctx.signal);
    try { const d = await kafka.describeGroup("notification-service"); x.lagFinal = groupLag(d.rows, REG_TOPIC); x.lag.cli.push([new Date().toISOString(), x.lagFinal.total]); } catch { ctx.gap("the final group lag could not be read"); }
    const ids = [...x.logical];
    x.inbox = await pgx.inboxCount(ids);
    x.times = await pgx.inboxTimes(ids);
    x.effects = await pgx.effectsCount(ids);
    x.m1 = await notif.metrics();
    const regEnd = await kafka.endOffsets(REG_TOPIC);
    const recs = await kafka.readRange(REG_TOPIC, x.regStart, regEnd);
    x.kafkaIds = recs.map((r) => r.headers.eventId ?? r.json?.eventId).filter((id) => x.logical.has(id));
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e07, rec = ctx.ed.rec, N = ctx.params.events;
    const vm = (localMs) => (ctx.ed.clock && localMs ? localMs + ctx.ed.clock.offsetMs : null);
    const peak = peakOf(x.lag?.cli ?? []), peakProm = peakOf(x.lag?.prom ?? []);
    const peakLag = peak ? Math.max(peak.peak, peakProm?.peak ?? 0) : null;
    const drainWindowMs = x.times?.firstReceivedMs && x.times?.lastProcessedMs ? x.times.lastProcessedMs - x.times.firstReceivedMs : null;
    const throughput = drainWindowMs && drainWindowMs > 0 ? Math.round((N / (drainWindowMs / 1000)) * 10) / 10 : null;
    const startedVm = x.insp1?.startedAtMs ?? null;
    const clearMs = startedVm && x.times?.lastProcessedMs ? x.times.lastProcessedMs - startedVm : null;
    const readyVm = vm(x.ready?.readyAtMs);
    const afterReadyMs = readyVm && x.times?.lastProcessedMs ? x.times.lastProcessedMs - readyVm : null;
    const uniqueKafka = new Set(x.kafkaIds ?? []);
    Object.assign(rec.kpis, { expectedLogicalEvents: N, committedOutboxRows: x.realOutbox?.length ?? null, physicalKafkaRecords: x.kafkaIds?.length ?? null, uniqueLogicalEvents: uniqueKafka.size, inboxRows: x.inbox?.rows ?? null, businessEffects: x.effects?.intents ?? null, duplicateDeliveries: x.kafkaIds ? x.kafkaIds.length - uniqueKafka.size : null, missingEvents: x.inbox ? N - x.inbox.distinct : null, peakConsumerLag: peakLag, recoverySeconds: clearMs !== null ? Math.round(clearMs / 100) / 10 : null });
    rec.series.push({ name: "consumerLag", unit: "records", points: x.lag?.cli ?? [], source: "kafka-consumer-groups --describe (sum of the partitions of events.Registration, sampled every ~2 s plus the CLI latency)" });
    rec.series.push({ name: "consumerLagBrokerGauge", unit: "records", points: x.lag?.prom ?? [], source: "Prometheus kafka_consumergroup_lag_sum (kafka-exporter, scrape interval 15 s)" });
    rec.series.push({ name: "recordsProcessedByConsumer", unit: "records (processed + duplicate)", points: x.lag?.processed ?? [], source: "notification-service lab endpoint /state counters, polled every 500 ms after the restart" });
    rec.latencyMs.semantics = "no per-event latency measured; the drain is characterised by the group lag series, the consumer's processed counter and the inbox timestamps (first received_at to last processed_at, database clock).";
    rec.observationWindow = { seconds: ctx.params.holdSec, reason: "the consumer stays down for this long after the last event was produced so that the backlog plateau and the empty downstream are observable" };
    rec.trace.push({ label: "backlog", eventId: null, notes: `${N} events`, stages: [stage("kafka_record", x.producedAt ?? null, "lab: last produce call returned (lab-host clock)"), stage("inbox_tx", x.times?.firstReceivedMs ?? null, "inbox_events.received_at of the first drained event"), stage("effect_committed", x.times?.lastProcessedMs ?? null, "inbox_events.processed_at of the last drained event")] });
    eov(ctx, "PEAK_LAG", `>= ${N}`, `${peakLag ?? "n/a"} (CLI ${peak?.peak ?? "n/a"}, broker gauge ${peakProm?.peak ?? "n/a"}); before the outage ${x.lagBefore?.total ?? "n/a"}`);
    eov(ctx, "DOWNSTREAM_WHILE_DOWN", "0 inbox rows for the N ids", `${x.beforeStart?.rows ?? "n/a"}`);
    eov(ctx, "AFTER_DRAIN", `inbox ${N}, intents ${N}, lag 0`, `inbox ${x.inbox?.rows} (${x.inbox?.distinct} distinct), intents ${x.effects?.intents} (${x.effects?.distinctIntents} distinct), lag ${x.lagFinal?.total ?? "n/a"}`);
    eov(ctx, "DRAIN", "measured", `drain window ${drainWindowMs !== null ? (drainWindowMs / 1000).toFixed(1) + " s" : "n/a"} (first received_at to last processed_at), ${throughput ?? "n/a"} events/s; container started to last effect ${clearMs !== null ? (clearMs / 1000).toFixed(1) + " s" : "n/a"}; last effect relative to the lab observing readiness ${afterReadyMs !== null ? (afterReadyMs / 1000).toFixed(1) + " s (negative: the backlog was already worked off when readiness was observed)" : "n/a"}`);
    ctx.ed.summary = `${N} events (${ctx.params.realRegistrations} real + ${N - ctx.params.realRegistrations} synthetic): peak lag ${peakLag ?? "n/a"}; inbox before restart ${x.beforeStart?.rows ?? "n/a"}; after drain inbox ${x.inbox?.rows}, intents ${x.effects?.intents}, lag ${x.lagFinal?.total ?? "n/a"}; drain ${drainWindowMs !== null ? (drainWindowMs / 1000).toFixed(1) + " s" : "n/a"} (${throughput ?? "n/a"} events/s); consumer start to last effect ${clearMs !== null ? (clearMs / 1000).toFixed(1) + " s" : "n/a"}`;
    const incomplete = !x.inbox || !x.stopped;
    return [
      I("CONSUMER_STOPPED", "The consumer was really down", "container not running and lab endpoint unreachable", x.stopped ? `container ${x.stopped.inspect.status} (exit ${x.stopped.inspect.exitCode}), ${x.stopped.at - x.stopCallAt} ms after the stop call` : "not observed", x.stopped ? "PASS" : "FAIL", "docker inspect, lab endpoint"),
      I("BACKLOG_GREW", "The backlog grew to at least N while the consumer was down", `peak group lag >= ${N}`, `peak ${peakLag ?? "n/a"} (before ${x.lagBefore?.total ?? "n/a"})`, peakLag !== null ? verdict(peakLag >= N) : "INCONCLUSIVE", `${SRC.kafka}; Prometheus kafka-exporter`),
      I("NO_DOWNSTREAM_EFFECT_WHILE_DOWN", "No effect for the N events while the consumer was down", "0 inbox rows for the N event ids just before the restart", `${x.beforeStart?.rows ?? "n/a"} row(s) after a ${ctx.params.holdSec} s hold`, x.beforeStart ? verdict(x.beforeStart.rows === 0) : "INCONCLUSIVE", SRC.notifdb),
      I("BACKLOG_DRAINED_NO_LOSS", "The backlog drained and every effect is present", `inbox ${N}, intents ${N}, projection effects present, lag 0`, `inbox ${x.inbox?.rows} (${x.inbox?.distinct} distinct), intents ${x.effects?.intents}, lag ${x.lagFinal?.total ?? "n/a"}, Kafka unique ids ${uniqueKafka.size}`, verdict(x.inbox?.distinct === N && x.inbox?.rows === N && x.effects?.intents === N && x.lagFinal?.total === 0 && uniqueKafka.size === N, incomplete || !x.lagFinal), `${SRC.notifdb}; ${SRC.kafka}`),
      I("NO_DUPLICATE_EFFECT", "No duplicate effect", `intents = distinct intents = ${N}`, `intents ${x.effects?.intents}, distinct ${x.effects?.distinctIntents}; duplicate deliveries absorbed by the inbox: ${x.sAfter?.counters?.duplicate ?? "n/a"}`, verdict(x.effects?.intents === N && x.effects?.distinctIntents === N, incomplete), SRC.notifdb),
      I("DRAIN_MEASURED", "Peak backlog, drain time and throughput were measured", "numbers", `peak ${peakLag ?? "n/a"} records; drain window ${drainWindowMs !== null ? (drainWindowMs / 1000).toFixed(1) + " s" : "n/a"}; ${throughput ?? "n/a"} events/s`, peakLag !== null && throughput !== null ? "PASS" : "INCONCLUSIVE", "inbox timestamps, group lag"),
    ];
  },
};
