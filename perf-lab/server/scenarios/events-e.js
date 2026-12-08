// E14 (direct dual write versus transactional outbox) and E17 (registration correctness under a messaging outage).
import { num } from "../lib/params.js";
import { lat, stage, until, iso } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { recordComponent } from "../lib/events/preflight.js";
import { faultEntry, restoreStack, waitConnectorsRunning, waitNotifReady } from "../lib/events/fault.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, REG_TOPIC } from "./events-common.js";

const common = { kind: "events", group: "events" };
const NOTIF = "notification-service";
const sel = (name, label, def, options) => ({ name, label, type: "select", default: def, options });
const HARD_DEADLINE_MS = 560_000;
const DIRECT_TOPIC = "events.LabDirect", OUTBOX_TOPIC = "events.LabOutbox";

// ------------------------------------------------------------------------------------------------ E14
/** Set arithmetic of the comparison: which committed ids never reached the topic. Pure; tested. */
export function missingFrom(committedIds, deliveredKeys) {
  const delivered = new Set(deliveredKeys);
  const missing = committedIds.filter((id) => !delivered.has(id));
  return { committed: committedIds.length, delivered: committedIds.length - missing.length, missing, extraKeys: [...delivered].filter((k) => !new Set(committedIds).has(k)).length };
}

async function labPost(ctx, replica, path, timeoutMs = 180_000) {
  try {
    const res = await fetch(`${replica.url}/internal/perf-lab/events/${path}`, { method: "POST", headers: { "X-Perf-Lab-Key": ctx.cfg.faultKey }, signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, json: res.ok ? await res.json() : null };
  } catch (err) { return { status: 0, json: null, error: err.name }; }
}

export const E14 = {
  ...common, id: "E14", key: "outbox-vs-dual-write", title: "Transactional outbox versus direct dual write", dashboard: "outbox", needs: ["kafka", "connect"], streaming: ["outbox-cdc"],
  pipelines: ["domain-outbox"], highlight: ["postgres", "wal", "debezium", "kafka"],
  faults: [{ component: "activity-service", action: "a crash between the database commit and the Kafka publication of every K-th change (simulated: the publish is skipped after the commit)", mechanism: "POST /internal/perf-lab/events/dual-write and /outbox-variant (lab flag, lab-only table perflab_e14_business, topics events.LabDirect and events.LabOutbox)" }],
  summary: "The same N business changes and the same failure pattern (every K-th change suffers a crash after the commit) run twice: once with the UNSAFE lab baseline that commits and then publishes directly to Kafka, once with the transactional outbox and Debezium. The direct variant loses exactly the skipped events; the outbox variant loses none.",
  architecture: "A dual write changes two systems (the database and Kafka) with no shared transaction: if the process dies, or the publish fails, after the database commit, the change is committed and the event never exists. The transactional outbox writes the event into an outbox table in the SAME database transaction as the business row, so the two are atomic; a separate relay (Debezium reading the WAL and its Outbox Event Router) publishes committed outbox rows, so a crash after the commit changes nothing: delivery is the relay's job. The experiment calls the activity lab endpoints on one replica with identical N and failEveryNth, then verifies independently of those endpoints: the committed business rows from PostgreSQL (the lab table perflab_e14_business, created after a baseline timestamp), the outbox rows, and the keys actually present on events.LabDirect and events.LabOutbox read back from Kafka. Missing = committed but never delivered after the bounded wait. THE DIRECT VARIANT IS AN UNSAFE BASELINE, existing only behind the lab flag, flagged `unsafeBaseline` in the result.",
  concepts: ["dual write problem", "transactional outbox", "change data capture", "atomicity", "unsafe baseline"],
  params: [num("count", "Business changes N per variant", 60, 10, 500, { unit: "changes" }), num("failEveryNth", "Crash after commit every K-th change", 5, 2, 50, { unit: "K" }), num("waitSec", "Bounded wait for Debezium to deliver", 45, 20, 120, { unit: "s" })],
  presetSets: [{ label: "60 changes, every 5th fails", params: { count: 60, failEveryNth: 5, waitSec: 45 } }, { label: "200 changes, every 10th", params: { count: 200, failEveryNth: 10, waitSec: 60 } }],
  invariants: meta([
    ["SAME_WORKLOAD", "Both variants committed the same number of business changes", "N rows per variant in perflab_e14_business"],
    ["DIRECT_LOSES_EXACTLY_THE_SKIPPED", "The unsafe baseline lost exactly the skipped events", "missing = floor(N / K) and the ids equal the skipped ids"],
    ["OUTBOX_LOSES_NONE", "The outbox variant lost none", "every committed change has a record on events.LabOutbox; one outbox row per change"],
    ["OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per business change", "N outbox rows (aggregate type LabOutbox)"],
    ["UNSAFE_BASELINE_CONFINED", "The unsafe baseline stays inside the lab", "topic events.LabDirect only; flagged unsafeBaseline in the result"],
  ]),
  sourceFiles: [FILES.labController, FILES.v5, FILES.recorder, FILES.outboxConnector],
  tests: [TESTS.lab, TESTS.events],
  limitations: [...EVENT_LIMITATIONS, "THE DIRECT DUAL WRITE IS AN UNSAFE LAB-ONLY BASELINE: it exists behind activity.perf-lab.enabled, writes only the lab table perflab_e14_business and events.LabDirect, and is never used by the product. The 'crash' is simulated by skipping the publish after the commit (the same observable result as a process death at that instant); a real crash is E05/E06 for the consumer side.", "Both variants run sequentially on one replica, so they do not contend with each other; the comparison is about correctness (which committed change got an event), not about latency or throughput.", "'Delivered' means a record with the change's id as key exists on the topic after a bounded wait of `waitSec` seconds; a Debezium that is slower than the wait would make the outbox variant look lossy (that would be reported as INCONCLUSIVE evidence of delay when the topic is still growing, not as PASS).", "Lab outbox rows (aggregate type LabOutbox) stay in registration_domain_outbox until the retention cleanup; they are routed to events.LabOutbox and never reach events.Registration, so no downstream consumer sees them."],
  async prepare(ctx) { ctx.ed.e14 = {}; },
  async warmup(ctx) {
    const x = ctx.ed.e14, { kafka, pgx } = ctx.ed;
    x.since = await pgx.e14Baseline();
    x.direct0 = await kafka.endOffsets(DIRECT_TOPIC); x.outbox0 = await kafka.endOffsets(OUTBOX_TOPIC);
    x.outboxRows0 = (await pgx.outboxStats())?.rows ?? null;
  },
  async run(ctx) {
    const x = ctx.ed.e14, { kafka, pgx } = ctx.ed, N = ctx.params.count, K = ctx.params.failEveryNth, r1 = ctx.cl.replicas[0];
    ctx.progress("RUNNING", 0, 4, "Direct dual write (UNSAFE baseline)");
    x.t0 = Date.now();
    x.directCall = await labPost(ctx, r1, `dual-write?count=${N}&failEveryNth=${K}`);
    x.directDoneAt = Date.now();
    ctx.tl(`direct dual write: HTTP ${x.directCall.status}; committed ${x.directCall.json?.committed}, sent ${x.directCall.json?.sent}, committed but never sent ${x.directCall.json?.committedButNeverSent}`);
    ctx.progress("RUNNING", 1, 4, "Transactional outbox variant");
    x.outboxCall = await labPost(ctx, r1, `outbox-variant?count=${N}&failEveryNth=${K}`);
    x.outboxDoneAt = Date.now();
    ctx.tl(`outbox variant: HTTP ${x.outboxCall.status}; committed ${x.outboxCall.json?.committed}, outbox rows ${x.outboxCall.json?.outboxRows}, failure injected after commit ${x.outboxCall.json?.failureInjectedAfterCommit}`);
    // the committed sets, from PostgreSQL (independent of the endpoint's own report)
    x.committedDirect = await pgx.e14Rows("DUAL_WRITE", x.since);
    x.committedOutbox = await pgx.e14Rows("OUTBOX", x.since);
    x.outboxRows = await pgx.outboxByAggregateIds("LabOutbox", x.committedOutbox);
    // bounded wait for Debezium
    ctx.progress("RUNNING", 2, 4, "Waiting for Debezium (bounded)");
    const bound = Date.now() + ctx.params.waitSec * 1000;
    const grown = (e, s) => Object.keys(e).reduce((a, p) => a + (e[p] - (s[p] ?? 0)), 0);
    let lastGrowth = -1, stable = 0;
    for (;;) {
      const e = await kafka.endOffsets(OUTBOX_TOPIC);
      const g = grown(e, x.outbox0);
      if (g >= x.committedOutbox.length) { stable = g === lastGrowth ? stable + 1 : 0; if (stable >= 1) break; }
      lastGrowth = g;
      if (Date.now() >= bound || ctx.stopped) break;
      await sleep(3000, ctx.signal);
    }
    x.waitedMs = Date.now() - x.outboxDoneAt;
    ctx.progress("RUNNING", 3, 4, "Reading both topics");
    x.direct1 = await kafka.endOffsets(DIRECT_TOPIC); x.outbox1 = await kafka.endOffsets(OUTBOX_TOPIC);
    x.directRecs = await kafka.readRange(DIRECT_TOPIC, x.direct0, x.direct1);
    x.outboxRecs = await kafka.readRange(OUTBOX_TOPIC, x.outbox0, x.outbox1);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e14, rec = ctx.ed.rec, N = ctx.params.count, K = ctx.params.failEveryNth;
    const dKeys = (x.directRecs ?? []).map((r) => r.key), oKeys = (x.outboxRecs ?? []).map((r) => r.key);
    const direct = missingFrom(x.committedDirect ?? [], dKeys), outbox = missingFrom(x.committedOutbox ?? [], oKeys);
    const skipped = new Set(x.directCall?.json?.committedButNeverSentIds ?? []);
    const expectedSkipped = Math.floor(N / K);
    const sameSkipped = direct.missing.length === skipped.size && direct.missing.every((id) => skipped.has(id));
    const outboxPhysical = oKeys.length, directPhysical = dKeys.length;
    const complete = Boolean(x.directCall?.json && x.outboxCall?.json && x.directRecs && x.outboxRecs);
    rec.variant = "comparison";
    rec.comparison = {
      title: "Direct dual write versus transactional outbox with Debezium (same N, same injected failure)",
      variants: [
        { name: "direct-dual-write", unsafeBaseline: true, metrics: { committedBusinessChanges: direct.committed, downstreamEvents: direct.delivered, missing: direct.missing.length, injectedFailures: x.directCall?.json?.committedButNeverSent ?? null, physicalKafkaRecords: directPhysical, topic: DIRECT_TOPIC } },
        { name: "outbox+debezium", unsafeBaseline: false, metrics: { committedBusinessChanges: outbox.committed, downstreamEvents: outbox.delivered, missing: outbox.missing.length, injectedFailures: x.outboxCall?.json?.failureInjectedAfterCommit ?? null, outboxRows: x.outboxRows?.size ?? null, physicalKafkaRecords: outboxPhysical, topic: OUTBOX_TOPIC } },
      ],
      verdictNote: `N = ${N}, failure after commit every ${K}-th change. The unsafe direct baseline committed ${direct.committed} changes and delivered ${direct.delivered}: ${direct.missing.length} committed change(s) have no event at all. The transactional outbox committed ${outbox.committed} and delivered ${outbox.delivered}: ${outbox.missing.length} missing. The failure happens after the commit in both variants; only the outbox variant has a durable record of the intent to publish.`,
    };
    Object.assign(rec.kpis, { expectedLogicalEvents: N, committedOutboxRows: x.outboxRows?.size ?? null, physicalKafkaRecords: outboxPhysical, uniqueLogicalEvents: outbox.delivered, missingEvents: outbox.missing.length, duplicateDeliveries: outboxPhysical - new Set(oKeys).size });
    rec.latencyMs.semantics = "no latency measured: this experiment compares which committed changes got an event.";
    rec.observationWindow = { seconds: Math.round((x.waitedMs ?? 0) / 1000), reason: "bounded wait for Debezium to deliver the outbox variant's rows to events.LabOutbox (stops early once the topic holds every row)" };
    rec.trace.push({ label: "direct dual write (UNSAFE)", eventId: direct.missing[0] ?? null, notes: "first committed-but-never-published change", stages: [stage("business_tx_commit", x.directDoneAt ?? null, "lab: end of the dual-write call (lab-host clock)"), stage("kafka_record", null, "unavailable", "no record exists for this change")] });
    rec.trace.push({ label: "outbox variant", eventId: x.committedOutbox?.[K - 1] ?? null, notes: "a change whose post-commit failure was injected", stages: [stage("business_tx_commit", x.outboxDoneAt ?? null, "lab: end of the outbox-variant call (lab-host clock)"), stage("outbox_row", x.outboxDoneAt ?? null, "registration_domain_outbox (committed with the business row)"), stage("kafka_record", (x.outboxRecs ?? []).find((r) => r.key === x.committedOutbox?.[K - 1])?.timestamp ?? null, "Kafka record timestamp")] });
    eov(ctx, "DIRECT", `committed ${N}, delivered ${N - expectedSkipped}, missing ${expectedSkipped}`, `committed ${direct.committed}, delivered ${direct.delivered}, missing ${direct.missing.length} (endpoint reported ${x.directCall?.json?.committedButNeverSent}); the missing ids ${sameSkipped ? "equal" : "DIFFER from"} the skipped ids`);
    eov(ctx, "OUTBOX", `committed ${N}, delivered ${N}, missing 0`, `committed ${outbox.committed}, delivered ${outbox.delivered}, missing ${outbox.missing.length}; outbox rows ${x.outboxRows?.size}; physical records ${outboxPhysical}`);
    ctx.ed.summary = `N=${N}, every ${K}th fails: direct baseline (UNSAFE) committed ${direct.committed}, delivered ${direct.delivered}, MISSING ${direct.missing.length}; outbox committed ${outbox.committed}, delivered ${outbox.delivered}, MISSING ${outbox.missing.length}`;
    const stillGrowing = outbox.missing.length > 0 && (x.waitedMs ?? 0) >= ctx.params.waitSec * 1000 - 3500;
    return [
      I("SAME_WORKLOAD", "Both variants committed the same number of business changes", `${N} rows each`, `direct ${direct.committed}, outbox ${outbox.committed}`, verdict(direct.committed === N && outbox.committed === N, !complete), "PostgreSQL perflab_e14_business (read-only role)"),
      I("DIRECT_LOSES_EXACTLY_THE_SKIPPED", "The unsafe baseline lost exactly the skipped events", `missing = ${expectedSkipped} (floor(N / K)) and the ids equal the ids the baseline skipped`, `missing ${direct.missing.length}; ids ${sameSkipped ? "equal the skipped ids" : "differ from the skipped ids"}; ${direct.extraKeys} unexpected key(s) on the topic`, verdict(direct.missing.length === expectedSkipped && sameSkipped && direct.extraKeys === 0, !complete), `${SRC.pg}; ${SRC.kafka}`),
      I("OUTBOX_LOSES_NONE", "The outbox variant lost none", "every committed change has a record on events.LabOutbox", `missing ${outbox.missing.length} of ${outbox.committed} after ${Math.round((x.waitedMs ?? 0) / 1000)} s${stillGrowing ? " (the wait ran out)" : ""}`, outbox.missing.length === 0 ? verdict(outbox.committed === N, !complete) : stillGrowing ? "INCONCLUSIVE" : "FAIL", `${SRC.pg}; ${SRC.kafka}`),
      I("OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per business change", `${N} outbox rows`, `${x.outboxRows?.size ?? "n/a"} outbox rows for ${outbox.committed} changes`, verdict(x.outboxRows?.size === N && outbox.committed === N, !complete), SRC.pg),
      I("UNSAFE_BASELINE_CONFINED", "The unsafe baseline stays inside the lab", "events.LabDirect only; the comparison flags it unsafeBaseline", `direct records ${directPhysical} on ${DIRECT_TOPIC}; flagged: ${rec.comparison.variants[0].unsafeBaseline}`, verdict(rec.comparison.variants[0].unsafeBaseline === true && !rec.comparison.variants[1].unsafeBaseline && x.directCall?.json?.topic === DIRECT_TOPIC, !complete), "lab endpoint, result"),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E17
export const E17 = {
  ...common, id: "E17", key: "registration-correctness-under-messaging-outage", title: "Registration correctness under a messaging outage", dashboard: "outbox", needs: ["kafka", "connect", "notif"], streaming: ["outbox-cdc", "notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["redis", "postgres", "wal", "debezium", "kafka", "consumer", "inbox"],
  faults: [{ component: "debezium / consumer", action: "stop kafka-connect and / or notification-service while registrations run through the real API", mechanism: "allowlisted docker stop / start of kafka-connect and notification-service (never Kafka, PostgreSQL or Redis)" }],
  summary: "Kafka Connect and / or the notification consumer are stopped while valid registrations run through the real API and the Redis Streams pipeline. Registration must keep working (accepted, fulfilled and CONFIRMED in PostgreSQL), never oversell, never duplicate an active registration, keep one committed outbox row per confirmation, and the downstream must catch up after the recovery.",
  architecture: "Registration is decoupled from Kafka by design: Redis admits the request, the Redis Streams consumer fulfils it with a PostgreSQL transaction that inserts the registration, takes the seat and writes the domain outbox row, and only then does anything leave PostgreSQL, through Debezium, Kafka and notification-service. None of the registration path waits for a Kafka-side component. The experiment stops the chosen Kafka-side components (allowlisted), runs V registrations on one event and C + 5 simultaneous registrations on an event of capacity C (overselling attempt), and checks DURING the outage from PostgreSQL that every registration is confirmed, capacity is respected, no active registration is duplicated, and one outbox row exists per confirmation and grows while Debezium is down; that nothing downstream moved when Connect is down; then recovers the components and measures the catch-up until inbox rows, notification intents and outbox rows are the same set of ids.",
  concepts: ["decoupling by outbox", "registration independent of Kafka", "no overselling", "outbox backlog", "catch-up after recovery"],
  params: [sel("outage", "Components stopped", "both", ["connect", "consumer", "both"]), num("registrations", "Registrations V (phase A)", 20, 10, 100, { unit: "users" }), num("smallCapacity", "Capacity C of the overselling phase (C + 5 users)", 10, 1, 50, { unit: "seats" })],
  presetSets: [{ label: "both stopped, 20 users, C = 10", params: { outage: "both", registrations: 20, smallCapacity: 10 } }, { label: "Debezium only", params: { outage: "connect", registrations: 20, smallCapacity: 10 } }, { label: "consumer only", params: { outage: "consumer", registrations: 20, smallCapacity: 10 } }],
  crossCheck: (v) => (v.smallCapacity + 5 > v.registrations ? ["registrations must be at least smallCapacity + 5 (the overselling phase needs C + 5 distinct users)"] : []),
  invariants: meta([
    ["REGISTRATION_WORKS_DURING_OUTAGE", "Registrations were accepted and confirmed while the components were down", "V accepted and CONFIRMED in PostgreSQL"],
    ["NO_OVERSELL", "Capacity was never exceeded", "C + 5 users on capacity C: exactly C confirmed, seats_taken = C, 5 rejected"],
    ["NO_DUPLICATE_ACTIVE", "No duplicate active registration", "0 duplicate active rows"],
    ["OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per confirmation, growing during the outage", "outbox rows = confirmations; V after phase A, V + C after phase B"],
    ["DOWNSTREAM_MISSING_DURING_OUTAGE", "The stopped stages produced nothing", "no inbox rows; no Kafka records when Connect is down"],
    ["BACKLOG_DRAINED_NO_LOSS", "After the recovery the downstream caught up", "outbox ids = Kafka ids = inbox ids; intents = confirmations"],
    ["NO_DUPLICATE_EFFECT", "No duplicate effect", "intents = distinct intents = confirmations"],
  ]),
  sourceFiles: [FILES.recorder, FILES.v5, FILES.outboxConnector, FILES.notifListener, "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/service/RegistrationFulfillmentService.java"],
  tests: [TESTS.events, TESTS.notif],
  limitations: [...EVENT_LIMITATIONS, "Phase B starts its C + 5 requests as a synchronised burst on one machine; the Redis admission is the oversell guard (atomic Lua) and PostgreSQL is the final check, but a laptop-scale burst does not prove behaviour at production concurrency.", "The outage is bounded by the experiment: components are stopped after the preflight and always restored in a finally. Stopping Kafka Connect also stops both connectors (cache invalidation CDC included).", "Catch-up time includes the restart of the stopped components (a Connect worker or a Spring Boot service needs tens of seconds on this machine) and is therefore dominated by start-up, not by the drain.", "Kafka offsets and records are read by a CLI in the broker container after the measured interval; 'nothing on Kafka during the outage' is read once, at the end of the outage."],
  async prepare(ctx) {
    ctx.onCleanup(async () => { const n = await restoreStack(ctx); if (n.length) ctx.log("warn", `restoration: ${n.join("; ")}`); });
    const V = ctx.params.registrations, C = ctx.params.smallCapacity;
    await ctx.provisionUsers(V);
    ctx.evA = await ctx.edEvent("E17 phase A", V + 10, { waitFence: false });
    ctx.evB = await ctx.edEvent("E17 oversell", C, { waitFence: false });
    ctx.ed.e17 = {};
  },
  async warmup(ctx) {
    const x = ctx.ed.e17, { kafka, pgx } = ctx.ed;
    await ctx.fetchParticipants(ctx.params.registrations); await ctx.client.warm(8);
    x.regStart = await kafka.endOffsets(REG_TOPIC);
    x.outbox0 = await pgx.outboxStats();
    x.slot0 = await pgx.slot("dbz_outbox_slot");
    x.notif0 = (await ctx.ed.notif.state()).json;
  },
  async run(ctx) {
    const x = ctx.ed.e17, { kafka, pgx, compose, connect, notif } = ctx.ed, rec = ctx.ed.rec, p = ctx.params;
    const V = p.registrations, C = p.smallCapacity, evA = ctx.evA, evB = ctx.evB;
    const stopConnect = p.outage !== "consumer", stopConsumer = p.outage !== "connect";
    const deadline = Date.now() + HARD_DEADLINE_MS;
    const fes = [];
    // ---- outage
    ctx.progress("RUNNING", 0, 6, "Stopping the Kafka-side components");
    x.outageAt = Date.now();
    try {
      if (stopConnect) { fes.push(faultEntry(rec, { component: "debezium", action: "docker stop kafka-connect (both connectors down)", mechanism: "allowlisted docker stop (SIGTERM, 20 s)" })); const r = await compose.act("kafka-connect", "stop"); if (!r.ok) throw new Error("docker stop of kafka-connect failed"); }
      if (stopConsumer) { fes.push(faultEntry(rec, { component: "consumer", action: "docker stop notification-service", mechanism: "allowlisted docker stop (SIGTERM, 20 s)" })); const r = await compose.act(NOTIF, "stop"); if (!r.ok) throw new Error("docker stop of notification-service failed"); }
      const down = await until(async () => {
        const [c, n] = await Promise.all([stopConnect ? connect.reachable() : Promise.resolve(false), stopConsumer ? notif.state(2000) : Promise.resolve({ status: 0 })]);
        return (!stopConnect || c === false) && (!stopConsumer || n.status === 0) ? true : null;
      }, { timeoutMs: 90_000, everyMs: 1000, signal: ctx.signal });
      x.downObservedAt = down ? Date.now() : null;
      if (down) { if (stopConnect) recordComponent(rec, "debezium", "stopped", "Connect REST (127.0.0.1:8183): no answer; docker stop completed"); if (stopConsumer) recordComponent(rec, "consumer", "stopped", "notification-service lab endpoint /state: connection refused; docker stop completed"); }
      else ctx.gap("the stopped component(s) were not observed down within 90 s");
      ctx.tl(`outage (${p.outage}) in place ${x.downObservedAt ? x.downObservedAt - x.outageAt : "?"} ms after the stop calls`);

      // ---- phase A: V registrations
      ctx.progress("RUNNING", 1, 6, `Phase A: ${V} registrations during the outage`);
      x.aStart = Date.now();
      let i = 0;
      for (const part of ctx.participants.slice(0, V)) { if (ctx.stopped) break; await ctx.join(part, evA, { track: false }); ctx.progress("RUNNING", ++i, V, "Phase A"); }
      await ctx.resolveUncertain();
      x.aAccepted = ctx.acceptedSet(evA).size;
      const aConf = await until(async () => (await pgx.registrationCounts(evA.id)).confirmed >= x.aAccepted, { timeoutMs: 90_000, everyMs: 700, signal: ctx.signal });
      x.aConfirmedAt = aConf ? Date.now() : null;
      if (!aConf) ctx.gap("phase A registrations were not all confirmed within 90 s");
      x.aRegs = await pgx.registrationCounts(evA.id); x.aEvent = await pgx.groupEvent(evA.id);
      x.aOutbox = (await pgx.outboxByGroupEvent(evA.id)).filter((o) => o.type === "RegistrationConfirmed");
      x.aJoinMs = ctx.joins.filter((j) => j.ev.id === evA.id).map((j) => j.ms);
      x.statsA = await pgx.outboxStats();

      // ---- phase B: C + 5 users, capacity C
      ctx.progress("RUNNING", 3, 6, `Phase B: ${C + 5} simultaneous registrations on capacity ${C}`);
      const pairs = ctx.participants.slice(0, C + 5).map((part) => ({ p: part, ev: evB }));
      x.bStart = Date.now();
      await ctx.joinBurst(pairs, { warm: false });
      await ctx.resolveUncertain();
      x.bAccepted = ctx.acceptedSet(evB).size;
      x.bJoins = ctx.joins.filter((j) => j.ev.id === evB.id);
      const bConf = await until(async () => (await pgx.registrationCounts(evB.id)).confirmed >= x.bAccepted, { timeoutMs: 90_000, everyMs: 700, signal: ctx.signal });
      if (!bConf) ctx.gap("phase B registrations were not all confirmed within 90 s");
      await ctx.finishTracking();
      await sleep(1500, ctx.signal);
      x.bRegs = await pgx.registrationCounts(evB.id); x.bEvent = await pgx.groupEvent(evB.id);
      x.bOutbox = (await pgx.outboxByGroupEvent(evB.id)).filter((o) => o.type === "RegistrationConfirmed");

      // ---- what the stopped stages did (still in the outage)
      ctx.progress("RUNNING", 4, 6, "Reading the downstream during the outage");
      const ids = [...x.aOutbox, ...x.bOutbox].map((o) => o.id);
      x.duringInbox = await pgx.inboxCount(ids);
      x.duringStats = await pgx.outboxStats();
      x.duringSlot = await pgx.slot("dbz_outbox_slot").catch(() => null);
      const end = await kafka.endOffsets(REG_TOPIC);
      const recs = (await kafka.readRange(REG_TOPIC, x.regStart, end)).filter((r) => [evA.id, evB.id].includes(r.json?.payload?.groupEventId));
      x.duringKafkaIds = new Set(recs.map((r) => r.headers.eventId ?? r.json?.eventId));
      x.duringAt = Date.now();
    } finally {
      ctx.progress("RUNNING", 5, 6, "Recovering the components");
      x.recoverAt = Date.now();
      try {
        if (stopConnect) await compose.act("kafka-connect", "start");
        if (stopConsumer) await compose.act(NOTIF, "start");
      } catch { /* restoreStack repairs */ }
    }
    if (stopConnect) { const c = await waitConnectorsRunning(ctx, { timeoutMs: 240_000 }); x.connectReadyAt = c.ok ? Date.now() : null; if (c.ok) { recordComponent(rec, "debezium", "recovered", "Connect REST: both connectors RUNNING with tasks RUNNING"); fes.filter((f) => f.entry.component === "debezium").forEach((f) => f.recovered()); } else ctx.gap("the connectors were not RUNNING within 240 s of the start"); }
    if (stopConsumer) { const n = await waitNotifReady(ctx, { timeoutMs: 300_000 }); x.consumerReadyAt = n.ok ? n.readyAtMs : null; if (n.ok) { recordComponent(rec, "consumer", "recovered", "lab endpoint /state answers, listener RUNNING, consumer group member present"); fes.filter((f) => f.entry.component === "consumer").forEach((f) => f.recovered()); } else ctx.gap("notification-service was not ready within 300 s of the start"); }
    // ---- catch-up
    const ids = [...x.aOutbox, ...x.bOutbox].map((o) => o.id);
    const caught = await until(async () => { const r = await pgx.inboxCount(ids); return r.distinct >= ids.length ? r : null; }, { timeoutMs: Math.max(30_000, Math.min(240_000, deadline - Date.now())), everyMs: 1500, signal: ctx.signal });
    x.caughtAt = caught ? Date.now() : null;
    if (!caught) ctx.gap("the downstream inbox did not catch up with every outbox row within the bound");
    await sleep(1500, ctx.signal);
    x.inboxFinal = await pgx.inboxCount(ids);
    x.effectsFinal = await pgx.effectsCount(ids);
    x.projA = await pgx.projectionByGroupEvent(evA.id); x.projB = await pgx.projectionByGroupEvent(evB.id);
    x.outboxFinalA = (await pgx.outboxByGroupEvent(evA.id)).filter((o) => o.type === "RegistrationConfirmed");
    x.outboxFinalB = (await pgx.outboxByGroupEvent(evB.id)).filter((o) => o.type === "RegistrationConfirmed");
    const end = await kafka.endOffsets(REG_TOPIC);
    x.kafkaRecs = (await kafka.readRange(REG_TOPIC, x.regStart, end)).filter((r) => [evA.id, evB.id].includes(r.json?.payload?.groupEventId));
    x.slotFinal = await pgx.slot("dbz_outbox_slot").catch(() => null);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e17, rec = ctx.ed.rec, p = ctx.params, V = p.registrations, C = p.smallCapacity;
    const sec = (a, b) => (a && b ? Math.round((b - a) / 100) / 10 : null);
    const connectDown = p.outage !== "consumer", consumerDown = p.outage !== "connect";
    const outboxIds = [...(x.outboxFinalA ?? []), ...(x.outboxFinalB ?? [])].map((o) => o.id);
    const kafkaIds = (x.kafkaRecs ?? []).map((r) => r.headers.eventId ?? r.json?.eventId), uniq = new Set(kafkaIds);
    const idsEqual = outboxIds.length > 0 && outboxIds.length === uniq.size && outboxIds.every((id) => uniq.has(id)) && x.inboxFinal?.distinct === outboxIds.length;
    const total = V + C;
    const rejected = (x.bJoins ?? []).filter((j) => j.kind === "rejection");
    const joinLat = lat(x.aJoinMs ?? []);
    const backlogRows = (x.aOutbox?.length ?? 0) + (x.bOutbox?.length ?? 0);
    Object.assign(rec.kpis, { httpAccepted: (x.aAccepted ?? 0) + (x.bAccepted ?? 0), confirmedRegistrations: (x.aRegs?.confirmed ?? 0) + (x.bRegs?.confirmed ?? 0), expectedLogicalEvents: total, committedOutboxRows: outboxIds.length, physicalKafkaRecords: kafkaIds.length, uniqueLogicalEvents: uniq.size, inboxRows: x.inboxFinal?.rows ?? null, businessEffects: x.effectsFinal?.intents ?? null, duplicateDeliveries: kafkaIds.length - uniq.size, missingEvents: outboxIds.filter((id) => !uniq.has(id)).length, recoverySeconds: sec(x.recoverAt, x.caughtAt) });
    rec.latencyMs.endToEnd = null;
    rec.latencyMs.semantics = "no end-to-end latency is claimed (components were stopped on purpose). Registration join latency during the outage (phase A, client-side, edge included) is reported in the expectedVsObserved entry REGISTRATION_LATENCY; catch-up time runs from the start calls of the stopped components to the observation that every outbox event has an inbox row (polled every 1.5 s) and includes their start-up.";
    rec.series.push({ name: "outboxRowsCommitted", unit: "rows (whole outbox table)", points: [[iso(x.aConfirmedAt), x.statsA?.rows ?? null], [iso(x.duringAt), x.duringStats?.rows ?? null]].filter((q) => q[0] && q[1] !== null), source: "registration_domain_outbox row count after phase A and after phase B (the table also holds other rows; the growth between the two points is the experiment's)" });
    rec.series.push({ name: "retainedWalBytes.dbz_outbox_slot", unit: "bytes", points: x.duringSlot ? [[iso(x.duringAt), x.duringSlot.retainedBytes]] : [], source: "pg_replication_slots (read-only role), one reading at the end of the outage (baseline " + (x.slot0 ? x.slot0.retainedBytes : "n/a") + " bytes before, " + (x.slotFinal ? x.slotFinal.retainedBytes : "n/a") + " bytes after the recovery)" });
    rec.observationWindow = { seconds: sec(x.outageAt, x.recoverAt) !== null ? Math.round(sec(x.outageAt, x.recoverAt)) : null, reason: `the outage of ${p.outage}: stopped after the preflight, restored in a finally` };
    rec.trace.push({ label: "outage", eventId: null, notes: `${V} registrations + ${C + 5} burst on capacity ${C}`, stages: [stage("business_tx_commit", x.aStart ?? null, "lab: first registration of phase A sent"), stage("outbox_row", x.duringAt ?? null, "lab: outbox rows read at the end of the outage"), stage("kafka_record", x.recoverAt ?? null, "lab: components started again"), stage("inbox_tx", x.caughtAt ?? null, "lab: inbox complete observed"), stage("effect_committed", x.caughtAt ?? null, "lab: inbox complete observed")] });
    eov(ctx, "PHASE_A", `${V} accepted, ${V} confirmed, ${V} outbox rows`, `accepted ${x.aAccepted}, confirmed ${x.aRegs?.confirmed} (seats_taken ${x.aEvent?.seatsTaken}), outbox ${x.aOutbox?.length}, duplicate active ${x.aRegs?.duplicateActive}; all confirmed ${sec(x.aStart, x.aConfirmedAt) ?? "n/a"} s after the first request`);
    eov(ctx, "PHASE_B", `capacity ${C}: ${C} confirmed, 5 rejected, seats_taken ${C}`, `accepted ${x.bAccepted}, rejected ${rejected.length} (${[...new Set(rejected.map((j) => j.code))].join(",") || "-"}), confirmed ${x.bRegs?.confirmed}, seats_taken ${x.bEvent?.seatsTaken}, duplicate active ${x.bRegs?.duplicateActive}`);
    eov(ctx, "REGISTRATION_LATENCY", "registrations do not wait for Kafka", joinLat ? `join latency during the outage (phase A): n ${joinLat.n}, p50 ${joinLat.p50} ms, p95 ${joinLat.p95} ms, max ${joinLat.max} ms` : "not measured");
    eov(ctx, "DURING_OUTAGE", connectDown ? "no Kafka record, no inbox row for these events" : "Kafka has the records, no inbox row", `Kafka unique ids ${x.duringKafkaIds?.size ?? "n/a"}, inbox rows ${x.duringInbox?.rows ?? "n/a"}, outbox rows ${backlogRows}; outbox table ${x.statsA?.rows ?? "n/a"} -> ${x.duringStats?.rows ?? "n/a"} rows; slot retained ${x.duringSlot ? (x.duringSlot.retainedBytes / 1024).toFixed(0) + " KiB" : "n/a"}`);
    eov(ctx, "CATCH_UP", `inbox = intents = ${total}`, `inbox ${x.inboxFinal?.rows} (${x.inboxFinal?.distinct} distinct), intents ${x.effectsFinal?.intents}, Kafka unique ${uniq.size}; caught up ${sec(x.recoverAt, x.caughtAt) ?? "n/a"} s after the start calls (Connect ready ${sec(x.recoverAt, x.connectReadyAt) ?? "n/a"} s, consumer ready ${sec(x.recoverAt, x.consumerReadyAt) ?? "n/a"} s)`);
    ctx.ed.summary = `outage ${p.outage}: phase A ${x.aRegs?.confirmed}/${V} confirmed (p95 ${joinLat?.p95 ?? "n/a"} ms), phase B capacity ${C} with ${C + 5} users: confirmed ${x.bRegs?.confirmed}, rejected ${rejected.length}; outbox rows ${backlogRows} during the outage, inbox ${x.duringInbox?.rows ?? "n/a"}, Kafka ${x.duringKafkaIds?.size ?? "n/a"}; after recovery inbox ${x.inboxFinal?.distinct}/${total}, caught up ${sec(x.recoverAt, x.caughtAt) ?? "n/a"} s`;
    const incomplete = !x.aRegs || !x.bRegs || !x.downObservedAt;
    const grew = x.statsA && x.duringStats && x.duringStats.rows - x.statsA.rows >= (x.bOutbox?.length ?? 0) && (x.bOutbox?.length ?? 0) > 0;
    return [
      I("REGISTRATION_WORKS_DURING_OUTAGE", "Registrations were accepted and confirmed while the components were down", `${V} accepted and CONFIRMED in PostgreSQL`, `accepted ${x.aAccepted}, confirmed ${x.aRegs?.confirmed}, seats_taken ${x.aEvent?.seatsTaken}; join p95 ${joinLat?.p95 ?? "n/a"} ms; ${x.aConfirmedAt ? "all confirmed " + sec(x.aStart, x.aConfirmedAt) + " s after the first request" : "NOT all confirmed in time"}`, verdict(x.aAccepted === V && x.aRegs?.confirmed === V && x.aEvent?.seatsTaken === V && Boolean(x.aConfirmedAt), incomplete), `${SRC.pg}; ${SRC.http}`),
      I("NO_OVERSELL", "Capacity was never exceeded", `capacity ${C} with ${C + 5} users: exactly ${C} confirmed, seats_taken ${C}, ${5} rejected`, `confirmed ${x.bRegs?.confirmed}, seats_taken ${x.bEvent?.seatsTaken}, accepted ${x.bAccepted}, rejected ${rejected.length}`, verdict((x.bRegs?.confirmed ?? Infinity) <= C && x.bRegs?.confirmed === C && x.bEvent?.seatsTaken === x.bRegs?.confirmed && rejected.length === 5, incomplete), SRC.pg),
      I("NO_DUPLICATE_ACTIVE", "No duplicate active registration", "0 duplicate active rows in both events", `phase A ${x.aRegs?.duplicateActive}, phase B ${x.bRegs?.duplicateActive}`, verdict(x.aRegs?.duplicateActive === 0 && x.bRegs?.duplicateActive === 0, incomplete), SRC.pg),
      I("OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per confirmation, growing during the outage", `${V} rows after phase A, ${V + C} after phase B, distinct registrations`, `phase A ${x.aOutbox?.length}, phase B ${x.bOutbox?.length}; whole table ${x.statsA?.rows ?? "n/a"} -> ${x.duringStats?.rows ?? "n/a"} rows (growth during phase B ${x.statsA && x.duringStats ? x.duringStats.rows - x.statsA.rows : "n/a"})`, verdict(x.aOutbox?.length === x.aRegs?.confirmed && x.bOutbox?.length === x.bRegs?.confirmed && x.aOutbox?.length === V && grew, incomplete || !x.duringStats), SRC.pg),
      I("DOWNSTREAM_MISSING_DURING_OUTAGE", "The stopped stages produced nothing", connectDown ? "no Kafka record and no inbox row for these events during the outage" : "Kafka has every record, the stopped consumer applied none", `Kafka unique ids ${x.duringKafkaIds?.size ?? "n/a"}, inbox rows ${x.duringInbox?.rows ?? "n/a"}`, x.duringInbox && x.duringKafkaIds ? verdict(x.duringInbox.rows === 0 && (connectDown ? x.duringKafkaIds.size === 0 : x.duringKafkaIds.size === total)) : "INCONCLUSIVE", `${SRC.notifdb}; ${SRC.kafka}`),
      I("BACKLOG_DRAINED_NO_LOSS", "After the recovery the downstream caught up", `outbox ids = Kafka ids = inbox ids (${total})`, `outbox ${outboxIds.length}, Kafka unique ${uniq.size} (physical ${kafkaIds.length}), inbox ${x.inboxFinal?.distinct}; caught up ${sec(x.recoverAt, x.caughtAt) ?? "never"} s after the start calls; slot after: ${x.slotFinal ? (x.slotFinal.active ? "active" : "INACTIVE") + ", " + x.slotFinal.walStatus : "n/a"}`, verdict(idsEqual && outboxIds.length === total && Boolean(x.caughtAt), incomplete || !x.kafkaRecs), `${SRC.pg}; ${SRC.kafka}; ${SRC.notifdb}`),
      I("NO_DUPLICATE_EFFECT", "No duplicate effect", `intents = distinct intents = ${total}; projections ${V} and ${C}`, `intents ${x.effectsFinal?.intents} (${x.effectsFinal?.distinctIntents} distinct), projection rows ${x.projA?.length} and ${x.projB?.length}`, verdict(x.effectsFinal?.intents === total && x.effectsFinal?.distinctIntents === total && x.projA?.length === V && x.projB?.length === C, incomplete || !x.effectsFinal), SRC.notifdb),
    ];
  },
};
