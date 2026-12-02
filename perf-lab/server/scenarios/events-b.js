// E04, E09, E10, E11: duplicate delivery, stale and out-of-order invalidation, the CDC version-fencing race,
// cross-instance invalidation.
import { num } from "../lib/params.js";
import { lat, stage, iso, cdcState, promDigest, syntheticChange, fenceOf, l1Invalidated, until } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence, cdcRecordsFor, envelope, handledTotal, toServer, CDC_TOPIC, REG_TOPIC } from "./events-common.js";
import { awaitState, joinOnce } from "./cache-common.js";

const common = { kind: "events", group: "events" };
// The lab gate that pauses reader A releases itself after 30 s (CacheLabControls.MAX_PAUSE). A wait for the fence that is
// longer than that would no longer be a race: after the auto-release reader A populates against a fence that has not moved.
// The wait is therefore bounded well below it.
const FENCE_BOUND_MS = 20_000;
const sel = (name, label, def, options) => ({ name, label, type: "select", default: def, options });

// ------------------------------------------------------------------------------------------------ E04
export const E04 = {
  ...common, id: "E04", key: "duplicate-delivery", faults: [{ component: "kafka", action: "byte-identical duplicate records of one synthetic event (10, 100, 500 copies; a burst of interleaved copies)", mechanism: "POST /internal/perf-lab/events/publish on notification-service (lab endpoint, header x-lab-synthetic)" }], title: "Duplicate event delivery", dashboard: "outbox", needs: ["kafka", "notif"], streaming: ["notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["kafka", "consumer", "inbox"],
  summary: "One synthetic domain event is published D+1 times (D byte-identical duplicates). The consumer must produce exactly one inbox row, one projection row and one notification intent, and its duplicate counter must equal the duplicates observed on Kafka. Then a burst of many events with many duplicates interleaved.",
  architecture: "Delivery is at-least-once: Debezium, the Kafka producer and the consumer's own redelivery can each deliver a record again. Effectively-once comes from the inbox: INSERT INTO inbox_events (consumer, event_id) ON CONFLICT DO NOTHING in the SAME database transaction as the projection and the notification intent; zero rows inserted means a duplicate and the effect is skipped. No lock, cache or in-memory set is relied on; the primary key is the correctness boundary. The experiment publishes through the notification-service lab endpoint (synthetic events only), then counts rows in notification_db, compares the consumer's own counters with the physical records read back from Kafka, and checks the aggregate state.",
  concepts: ["at-least-once delivery", "inbox idempotency", "primary key as the correctness boundary", "effectively-once effects"],
  params: [sel("sequence", "Duplicate counts (sequential)", "10,100,500", ["10", "100", "500", "10,100,500"]), num("burstEvents", "Burst: distinct events", 20, 1, 100, { unit: "events" }), num("burstDuplicates", "Burst: duplicate copies", 200, 0, 1000, { unit: "copies" })],
  presetSets: [{ label: "10, 100, 500 + burst", params: { sequence: "10,100,500", burstEvents: 20, burstDuplicates: 200 } }, { label: "quick (10)", params: { sequence: "10", burstEvents: 5, burstDuplicates: 20 } }],
  invariants: meta([
    ["ONE_INBOX_ROW_PER_EVENT", "Exactly one inbox row per event", "1 for each sequential event"],
    ["ONE_EFFECT_PER_EVENT", "Exactly one projection row and one intent per event", "1 projection (CONFIRMED, version 1), 1 intent"],
    ["DUPLICATE_COUNTER_EQUALS_PHYSICAL", "The duplicate counter equals the physical duplicates", "duplicate delta = D; Kafka copies = D + 1"],
    ["BURST_EXACTLY_ONCE", "A burst of interleaved duplicates is applied once per event", "inbox = intents = projections = distinct events; duplicate delta = copies"],
    ["NO_FAILURES", "No failed or dead-lettered record", "failed and dlt deltas = 0"],
  ]),
  sourceFiles: [FILES.notifListener, FILES.notifLab],
  tests: [TESTS.notif],
  limitations: [...EVENT_LIMITATIONS, "The consumer runs with concurrency 1, so duplicates are processed one after another on a single thread: this experiment shows idempotency under massive redelivery, NOT a race between concurrent transactions. The concurrent insert race (50 threads, one event id) is covered by the notification-service integration tests.", "Duplicates here are synthetic byte-identical records published by the lab endpoint (x-lab-synthetic header); they stand for redelivery by any upstream stage."],
  async prepare(ctx) { ctx.ed.e04 = { phases: [] }; },
  async warmup(ctx) { const x = ctx.ed.e04; x.regStart = await ctx.ed.kafka.endOffsets(REG_TOPIC); x.s0 = (await ctx.ed.notif.state()).json; },
  async run(ctx) {
    const x = ctx.ed.e04, notif = ctx.ed.notif;
    const counters = async () => (await notif.state()).json?.counters ?? null;
    const drain = async (expectTotal, base, timeoutMs) => {
      const r = await until(async () => { const c = await counters(); return c && (c.processed + c.duplicate) - (base.processed + base.duplicate) >= expectTotal ? c : null; }, { timeoutMs, everyMs: 500, signal: ctx.signal });
      if (r) await sleep(1000, ctx.signal);
      return r ? await counters() : null;
    };
    const ds = ctx.params.sequence.split(",").map(Number);
    for (const [idx, D] of ds.entries()) {
      if (ctx.stopped) break;
      ctx.progress("RUNNING", idx, ds.length + 1, `Publishing one event with ${D} duplicates`);
      const base = await counters();
      const t0 = Date.now();
      const pub = await notif.publish({ count: 1, duplicates: D });
      if (pub.status !== 200) { ctx.gap(`publish for D=${D} failed (HTTP ${pub.status})`); continue; }
      const id = pub.json.eventIds[0];
      const after = await drain(D + 1, base, 60_000 + D * 400);
      if (!after) ctx.gap(`the consumer did not process ${D + 1} records within the bound (D=${D})`);
      const ph = { D, eventId: id, physicalPublished: pub.json.physicalRecords, publishedAt: t0, drainMs: after ? Date.now() - t0 : null, base, after };
      ph.intent = await ctx.ed.pgx.intentByEventId(id);
      ph.inbox = await ctx.ed.pgx.inboxByEventIds([id]);
      ph.projection = ph.intent ? await ctx.ed.pgx.projectionByGroupEvent(ph.intent.groupEventId) : [];
      ph.effects = await ctx.ed.pgx.effectsByEventIds([id]);
      x.phases.push(ph);
      ctx.tl(`D=${D}: published ${pub.json.physicalRecords} record(s); inbox rows ${ph.inbox.rows}; intents ${ph.effects.intents}; processed +${after ? after.processed - base.processed : "?"}, duplicate +${after ? after.duplicate - base.duplicate : "?"}`);
    }
    // burst
    ctx.progress("RUNNING", ds.length, ds.length + 1, "Burst of interleaved duplicates");
    const { burstEvents: E, burstDuplicates: B } = ctx.params;
    const base = await counters(), t0 = Date.now();
    const pub = await notif.publish({ count: E, duplicates: B });
    if (pub.status === 200) {
      const after = await drain(E + B, base, 90_000 + B * 400);
      if (!after) ctx.gap("the consumer did not process the burst within the bound");
      x.burst = { E, B, ids: pub.json.eventIds, physical: pub.json.physicalRecords, base, after, drainMs: after ? Date.now() - t0 : null, inbox: await ctx.ed.pgx.inboxByEventIds(pub.json.eventIds), effects: await ctx.ed.pgx.effectsByEventIds(pub.json.eventIds) };
    } else ctx.gap(`burst publish failed (HTTP ${pub.status})`);
    x.sEnd = (await notif.state()).json;
    x.regEnd = await ctx.ed.kafka.endOffsets(REG_TOPIC);
    const ids = new Set([...x.phases.map((p) => p.eventId), ...(x.burst?.ids ?? [])]);
    const recs = await ctx.ed.kafka.readRange(REG_TOPIC, x.regStart, x.regEnd);
    x.copies = new Map();
    for (const r of recs) { const id = r.headers.eventId ?? r.json?.eventId; if (ids.has(id)) x.copies.set(id, (x.copies.get(id) ?? 0) + 1); }
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e04, rec = ctx.ed.rec;
    const d = (a, b, k) => (a && b ? b[k] - a[k] : null);
    const seqOk = (p) => p.inbox?.rows === 1 && p.inbox?.distinct === 1;
    const effOk = (p) => p.effects?.intents === 1 && p.projection?.length === 1 && p.projection[0].status === "CONFIRMED" && p.projection[0].aggregateVersion === 1;
    const dupOk = (p) => p.after && d(p.base, p.after, "duplicate") === p.D && d(p.base, p.after, "processed") === 1 && (x.copies.get(p.eventId) ?? 0) === p.D + 1;
    const burstDupOk = x.burst?.after && d(x.burst.base, x.burst.after, "duplicate") === x.burst.B && d(x.burst.base, x.burst.after, "processed") === x.burst.E;
    const sumD = x.phases.reduce((a, p) => a + p.D, 0) + (x.burst?.B ?? 0);
    const sumUnique = x.phases.length + (x.burst?.E ?? 0);
    const physical = [...x.copies.values()].reduce((a, b) => a + b, 0);
    Object.assign(rec.kpis, { expectedLogicalEvents: sumUnique, physicalKafkaRecords: physical, uniqueLogicalEvents: x.copies.size, duplicateDeliveries: d(x.s0?.counters, x.sEnd?.counters, "duplicate"), inboxRows: x.phases.reduce((a, p) => a + (p.inbox?.rows ?? 0), 0) + (x.burst?.inbox?.rows ?? 0), businessEffects: x.phases.reduce((a, p) => a + (p.effects?.intents ?? 0), 0) + (x.burst?.effects?.intents ?? 0), dltRecords: d(x.s0?.counters, x.sEnd?.counters, "dlt") });
    rec.latencyMs.semantics = "no per-event latency measured; the series records how long the consumer needed to drain each sequence (publish call start to the last counter movement, polled every 500 ms, so +-0.5 s).";
    rec.series.push({ name: "drainSeconds", unit: "s", points: x.phases.filter((p) => p.drainMs !== null).map((p) => [iso(p.publishedAt), p.drainMs / 1000]), source: "lab: publish start to counters caught up" });
    for (const p of x.phases) {
      rec.trace.push({ label: `D=${p.D}`, eventId: p.eventId, notes: `${p.physicalPublished} physical record(s) published`, stages: [
        stage("kafka_record", p.publishedAt, "lab: publish call start (lab-host clock)", `${x.copies.get(p.eventId) ?? "?"} physical copies read back from Kafka`),
        stage("inbox_tx", null, "unavailable", "inbox received_at not read for synthetic events"),
        stage("duplicate_rejected", p.after ? p.publishedAt + (p.drainMs ?? 0) : null, "counter delta", `${d(p.base, p.after, "duplicate")} duplicates rejected`)] });
      eov(ctx, `INBOX_D${p.D}`, "1 row", `${p.inbox?.rows}`); eov(ctx, `DUPLICATES_D${p.D}`, `${p.D}`, `${d(p.base, p.after, "duplicate")} (Kafka copies ${x.copies.get(p.eventId) ?? "?"})`);
    }
    if (x.burst) eov(ctx, "BURST", `${x.burst.E} effects, ${x.burst.B} duplicates`, `inbox ${x.burst.inbox?.rows}, intents ${x.burst.effects?.intents}, projections ${x.burst.effects?.projections}, duplicate +${d(x.burst.base, x.burst.after, "duplicate")}`);
    ctx.ed.summary = `${x.phases.map((p) => `D=${p.D}: inbox ${p.inbox?.rows}, duplicates +${d(p.base, p.after, "duplicate")}`).join("; ")}; burst ${x.burst ? `${x.burst.E} events x ${x.burst.B} copies: inbox ${x.burst.inbox?.rows}` : "not run"}; ${sumD} duplicates in total`;
    const unknown = !x.phases.length;
    return [
      I("ONE_INBOX_ROW_PER_EVENT", "Exactly one inbox row per event", "1 for each sequential event", x.phases.map((p) => `D=${p.D}: ${p.inbox?.rows} row(s)`).join("; "), verdict(x.phases.every(seqOk), unknown), SRC.notifdb),
      I("ONE_EFFECT_PER_EVENT", "Exactly one projection row and one intent per event", "1 projection (CONFIRMED, version 1), 1 intent", x.phases.map((p) => `D=${p.D}: intents ${p.effects?.intents}, projection rows ${p.projection?.length} (${p.projection?.[0]?.status} v${p.projection?.[0]?.aggregateVersion})`).join("; "), verdict(x.phases.every(effOk), unknown), SRC.notifdb),
      I("DUPLICATE_COUNTER_EQUALS_PHYSICAL", "The duplicate counter equals the physical duplicates", "duplicate delta = D and Kafka copies = D + 1", x.phases.map((p) => `D=${p.D}: duplicate +${d(p.base, p.after, "duplicate")}, processed +${d(p.base, p.after, "processed")}, Kafka copies ${x.copies.get(p.eventId) ?? "?"}`).join("; "), verdict(x.phases.every(dupOk), unknown), `${SRC.notif}; ${SRC.kafka}`),
      I("BURST_EXACTLY_ONCE", "A burst of interleaved duplicates is applied once per event", "inbox = intents = projections = distinct events; duplicate delta = copies", x.burst ? `${x.burst.E} events, ${x.burst.B} copies: inbox ${x.burst.inbox?.rows} (${x.burst.inbox?.distinct} distinct), intents ${x.burst.effects?.intents}, projections ${x.burst.effects?.projections}, duplicate +${d(x.burst.base, x.burst.after, "duplicate")}, processed +${d(x.burst.base, x.burst.after, "processed")}` : "burst not completed", x.burst ? verdict(burstDupOk && x.burst.inbox?.rows === x.burst.E && x.burst.inbox?.distinct === x.burst.E && x.burst.effects?.intents === x.burst.E && x.burst.effects?.projections === x.burst.E) : "INCONCLUSIVE", `${SRC.notifdb}; ${SRC.notif}`),
      I("NO_FAILURES", "No failed or dead-lettered record", "failed and dlt deltas = 0", `failed +${d(x.s0?.counters, x.sEnd?.counters, "failed")}, dlt +${d(x.s0?.counters, x.sEnd?.counters, "dlt")}, invalid +${d(x.s0?.counters, x.sEnd?.counters, "invalid")}`, verdict(d(x.s0?.counters, x.sEnd?.counters, "failed") === 0 && d(x.s0?.counters, x.sEnd?.counters, "dlt") === 0, !x.sEnd), SRC.notif),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E09
export const E09 = {
  ...common, id: "E09", key: "stale-out-of-order-invalidation", faults: [{ component: "kafka", action: "synthetic CDC records produced in the order revisions 10, 12, 11, 12, 13 (application-level reordering)", mechanism: "kafka-console-producer in the broker container to otc.public.group_events (allowlisted topic, header x-lab-synthetic)" }], title: "Stale and out-of-order invalidation", dashboard: "cachecdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-consumer"],
  pipelines: ["cdc-cache"], highlight: ["kafka", "consumer", "redis", "caffeine"],
  summary: "Debezium-shaped SYNTHETIC change records for one event are produced in the order revisions 10, 12, 11, 12, 13. The Redis fence must never decrease (10, 12, 12, 12, 13), duplicates must be harmless, the older revision ignored, and afterwards no rebuild may repopulate a lower revision.",
  architecture: "Invalidation applies a revision with rc-invalidate.lua: the fence only ever moves up, so an older, duplicate or reordered record cannot undo a newer one. The reordering here is APPLICATION-LEVEL and synthetic (the lab produces the records in that order to a single partition of the CDC topic); Kafka itself preserves order within a partition, so this models retries, replays or a producer that reorders, not a Kafka defect. After each record the lab polls both replicas' L1 watermark, L2 revision and fence. At the end a normal read is made: PostgreSQL still holds revision 1, which is lower than the fence 13, so the rebuild must be REJECTED as stale and the lower revision must not be cached.",
  concepts: ["monotonic fence", "idempotent invalidation", "out-of-order delivery", "stale population rejected"],
  params: [],
  presetSets: [],
  invariants: meta([
    ["ALL_PROCESSED", "Every synthetic record was handled", "5 records handled, none dead-lettered"],
    ["FENCE_MONOTONIC", "The fence never decreased", "10, 12, 12, 12, 13"],
    ["DUPLICATE_HARMLESS", "The duplicate 12 changed nothing", "outcome noop, fence unchanged"],
    ["OLDER_IGNORED", "The older revision 11 was ignored", "outcome noop, fence stays 12"],
    ["NO_STATE_REGRESSION", "No rebuild repopulated a lower revision", "after the final record the stale rebuild (DB revision 1 < fence 13) is rejected and no layer holds revision < 13"],
  ]),
  sourceFiles: [FILES.cdcConsumer, FILES.invalidateLua, FILES.populateLua, "deploy/event-driven/samples/cdc-group-events-update-revision.json"],
  tests: [TESTS.cdc],
  limitations: [...EVENT_LIMITATIONS, "SYNTHETIC records: the synthetic envelope has the shape of the real captured samples (deploy/event-driven/samples) but was produced by the lab, not by Debezium; the revision values 10..13 do not exist in the database (the real revision stays 1), which is exactly what makes the final stale-rebuild check meaningful.", "Because the real revision is 1, this event's cache is unusable afterwards (the fence is 13): the event is synthetic and is cancelled at the end of the run.", "The processing of a record is detected through the consumer's own counters (applied/noop/irrelevant), which also move for records of other events; another producer on the topic during the run can make the wait return early (the fence reading still decides the verdict)."],
  async prepare(ctx) { ctx.ed.e09 = { steps: [] }; ctx.ev1 = await ctx.edEvent("E09 out of order", 50); },
  async warmup(ctx) { for (const r of ctx.cl.active()) await ctx.cl.read(r, ctx.ev1.id); },
  async run(ctx) {
    const x = ctx.ed.e09, ev = ctx.ev1, reps = ctx.cl.active();
    x.snap0 = await ctx.cl.snapshot({ pk: false });
    x.state0 = await Promise.all(reps.map((r) => ctx.cl.state(r, ev.id)));
    const order = [10, 12, 11, 12, 13];
    for (const [i, v] of order.entries()) {
      if (ctx.stopped) break;
      ctx.progress("RUNNING", i, order.length, `Producing the synthetic record for revision ${v}`);
      const before = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)));
      const sent = Date.now();
      const ch = syntheticChange({ id: ev.id, before: v - 1, after: v, tsMs: sent });
      await ctx.ed.kafka.produce(CDC_TOPIC, [{ key: ch.key, value: ch.value }]);
      const done = await until(async () => { const now = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r))); const d = now.reduce((a, s, k) => a + ((handledTotal(s) ?? 0) - (handledTotal(before[k]) ?? 0)), 0); return d >= 1 ? now : null; }, { timeoutMs: 60_000, everyMs: 200, signal: ctx.signal });
      if (!done) { ctx.gap(`the record for revision ${v} was not handled within 60 s`); x.steps.push({ v, handled: false }); continue; }
      await sleep(400, ctx.signal);
      const now = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)));
      const states = await Promise.all(reps.map((r) => ctx.cl.state(r, ev.id)));
      const delta = (k) => reps.map((r, j) => (now[j]?.counters?.[k] ?? 0) - (before[j]?.counters?.[k] ?? 0));
      const handlerIdx = delta("applied").findIndex((n) => n > 0) >= 0 ? delta("applied").findIndex((n) => n > 0) : delta("noop").findIndex((n) => n > 0);
      x.steps.push({ v, handled: true, producedAt: sent, outcome: delta("applied").some((n) => n > 0) ? "applied" : delta("noop").some((n) => n > 0) ? "noop" : "other", handler: handlerIdx >= 0 ? reps[handlerIdx].name : null, dlt: delta("deadLettered").reduce((a, b) => a + b, 0) + delta("invalid").reduce((a, b) => a + b, 0),
        fence: Math.max(...states.map((s) => fenceOf(s) ?? 0)), per: reps.map((r, j) => ({ replica: r.name, fence: fenceOf(states[j]), l2: states[j]?.l2?.dataRevision ?? null, l1Revision: states[j]?.l1?.revision ?? null, l1Watermark: states[j]?.l1?.watermark ?? null })) });
      ctx.tl(`record ${v}: ${x.steps[x.steps.length - 1].outcome} by ${x.steps[x.steps.length - 1].handler}; fence ${x.steps[x.steps.length - 1].fence}`);
    }
    // the final normal read: the database revision is still 1, lower than the fence
    x.dbRevision = await ctx.ed.pgx.groupEvent(ev.id);
    const a = await ctx.cl.snapshot({ pk: false });
    x.read = await ctx.cl.read(reps[0], ev.id);
    x.read2 = reps[1] ? await ctx.cl.read(reps[1], ev.id) : null;
    await sleep(500, ctx.signal);
    const b = await ctx.cl.snapshot({ pk: false });
    x.readDelta = ctx.cl.delta(a, b);
    x.finalStates = await Promise.all(reps.map((r) => ctx.cl.state(r, ev.id)));
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e09, rec = ctx.ed.rec, ev = ctx.ev1;
    const fences = x.steps.map((s) => s.fence), outcomes = x.steps.map((s) => s.outcome);
    const fenceSeq = fences.join(", ");
    const monotone = fences.every((f, i) => i === 0 || f >= fences[i - 1]);
    const staleRejected = x.readDelta?.total.fence.rejectedStale ?? null;
    const lowerHeld = (x.finalStates ?? []).some((s) => (s?.l1?.revision != null && s.l1.revision < 13) || (s?.l2?.dataRevision != null && s.l2.dataRevision < 13));
    rec.kpis.cdcCapturedEvents = x.steps.filter((s) => s.handled).length;
    rec.kpis.fenceAdvancements = fences.filter((f, i) => i === 0 ? f > 1 : f > fences[i - 1]).length;
    rec.kpis.staleRejected = staleRejected;
    rec.latencyMs.semantics = "no latency measured in this experiment";
    rec.series.push({ name: "fence", unit: "revision", points: x.steps.filter((s) => s.handled).map((s) => [iso(s.producedAt), s.fence]), source: "replica lab state endpoint (l2.fence), polled after each record" });
    x.steps.forEach((s) => rec.trace.push({ label: `record revision ${s.v} (synthetic)`, eventId: ev.id, notes: `outcome ${s.outcome}; handled by ${s.handler}`, stages: [stage("kafka_record", s.producedAt, "lab: record produced (lab-host clock)", "SYNTHETIC, produced by the lab"), stage("fence_advanced", s.handled ? s.producedAt : null, "state endpoint poll after the record", `fence ${s.fence}`), ...s.per.map((p) => stage("l1_invalidated", s.producedAt, "state endpoint poll", `L1 revision ${p.l1Revision}, watermark ${p.l1Watermark}, L2 ${p.l2}`, { replica: p.replica }))] }));
    eov(ctx, "FENCE_SEQUENCE", "10, 12, 12, 12, 13", fenceSeq); eov(ctx, "OUTCOMES", "applied, applied, noop, noop, applied", outcomes.join(", "));
    eov(ctx, "FINAL_READ", "stale rebuild rejected (DB revision 1 < fence 13); nothing below 13 cached", `DB revision ${x.dbRevision?.revision}; stale rejections +${staleRejected}; lower revision held: ${lowerHeld}; read answered HTTP ${x.read?.status}`);
    ctx.ed.summary = `fence ${fenceSeq}; outcomes ${outcomes.join("/")}; stale rebuild rejections +${staleRejected}`;
    const all = x.steps.length === 5 && x.steps.every((s) => s.handled);
    return [
      I("ALL_PROCESSED", "Every synthetic record was handled", "5 records handled, none dead-lettered", `${x.steps.filter((s) => s.handled).length}/5 handled; dead-lettered or invalid: ${x.steps.reduce((a, s) => a + (s.dlt ?? 0), 0)}`, verdict(all && x.steps.every((s) => s.dlt === 0), x.steps.length === 0), SRC.counters),
      I("FENCE_MONOTONIC", "The fence never decreased", "10, 12, 12, 12, 13", `observed fence after each record: ${fenceSeq}`, verdict(all && monotone && fenceSeq === "10, 12, 12, 12, 13", !all), SRC.state),
      I("DUPLICATE_HARMLESS", "The duplicate 12 changed nothing", "outcome noop, fence unchanged (12)", `record 4 (12): ${x.steps[3]?.outcome}, fence ${x.steps[3]?.fence}`, verdict(x.steps[3]?.outcome === "noop" && x.steps[3]?.fence === 12, !x.steps[3]?.handled), SRC.counters),
      I("OLDER_IGNORED", "The older revision 11 was ignored", "outcome noop, fence stays 12", `record 3 (11): ${x.steps[2]?.outcome}, fence ${x.steps[2]?.fence}`, verdict(x.steps[2]?.outcome === "noop" && x.steps[2]?.fence === 12, !x.steps[2]?.handled), SRC.counters),
      I("NO_STATE_REGRESSION", "No rebuild repopulated a lower revision", "the stale rebuild is rejected (DB revision 1 < fence 13); no layer holds a revision below 13", `DB revision ${x.dbRevision?.revision}; read HTTP ${x.read?.status}; stale rejections +${staleRejected}; L1/L2 hold a revision below 13: ${lowerHeld}`, verdict(!lowerHeld && x.read?.status === 200 && (staleRejected ?? 0) >= 1, !x.finalStates || staleRejected === null), `${SRC.counters}; ${SRC.state}`),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E10
export const E10 = {
  ...common, id: "E10", key: "cdc-version-fencing-race", faults: [{ component: "redis", action: "a cache rebuild is paused between the PostgreSQL load and the fenced population until the fence advanced", mechanism: "lab-only rebuild gate (/internal/perf-lab/cache/gate/{id}/arm and /release)" }], title: "CDC and version-fencing race", dashboard: "cachecdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-cdc"],
  pipelines: ["cdc-cache"], highlight: ["postgres", "wal", "debezium", "kafka", "consumer", "redis", "caffeine"],
  summary: "C06 in CDC mode. Reader A loads revision 1 and is paused before it populates; revision 2 is committed (the event is cancelled); Debezium and Kafka advance the fence ASYNCHRONOUSLY; A resumes and its population of revision 1 must be rejected. The commit-to-fence interval is the asynchronous consistency window.",
  architecture: "With the polling relay the fence advanced from a table poll; with CDC it advances after Debezium has read the WAL, published to Kafka and the consumer has applied the record. That is the asynchronous consistency window: a reader that loaded revision 1 BEFORE the commit and populates AFTER the commit but BEFORE the fence advances would be accepted (population is fenced by the fence value only). Here the pause is held until the fence has advanced, so the fence rejects the stale population (rc-populate.lua). Eligibility is never read from the cache: a registration attempt still answers 409 CANCELLED from PostgreSQL/Redis admission.",
  concepts: ["asynchronous consistency window", "version-fenced population", "stale rebuild rejected", "admission is authoritative"],
  params: [sel("gateOn", "Reader A runs on", "other", ["other", "consumer"])],
  presetSets: [{ label: "reader A on the replica that does NOT host the CDC consumer", params: { gateOn: "other" } }, { label: "reader A on the replica that hosts the CDC consumer", params: { gateOn: "consumer" } }],
  invariants: meta([
    ["A_LOADED_V1", "Reader A loaded revision 1 and was paused", "gate reached with loaded revision 1; nothing cached while paused"],
    ["B_COMMITTED_V2", "Revision 2 committed", "PostgreSQL revision 2, status CANCELLED"],
    ["FENCE_ADVANCED_BY_CDC", "The fence advanced to 2 through CDC before A resumed", "L2 fence 2 and L1 watermark 2 while A is paused; Kafka record revision 2 exists; relay processed 0"],
    ["STALE_POPULATION_REJECTED", "The population of revision 1 was rejected", "fence.rejected{stale_version} +1"],
    ["OBSOLETE_NEVER_CACHED", "Revision 1 was never held by L1 or L2", "no sample of L1 or L2 showed revision 1"],
    ["NEXT_READ_V2", "The next read returns revision 2", "CANCELLED on every replica; L1 and L2 revision 2"],
    ["ADMISSION_AUTHORITATIVE", "Admission refuses the cancelled event on its own authority", "join answers 409 CANCELLED"],
  ]),
  sourceFiles: [FILES.orchestrator, FILES.populateLua, FILES.invalidateLua, FILES.cdcConsumer],
  tests: [TESTS.cdc],
  limitations: [...EVENT_LIMITATIONS, "CONTROLLED RACE: the pause is a lab-only gate between the origin load and the population (as in C06). The window between the commit and the fence advance is measured, not removed: a population racing INSIDE that window would be accepted by design and bounded by the L1/L2 TTLs.", "'L1 and L2 never held revision 1' is established by sampling replica-1's state every ~15 ms; a state shorter than that could be missed. The authoritative check is the rejection counter.", "If the fence does not advance within 20 s while the gate holds reader A (the gate itself auto-releases after 30 s, so the wait must stay below that), the race precondition never held: that invariant and the ones that depend on it are INCONCLUSIVE, not PASS. On this laptop the Docker VM stalls under host load (observed: a Redis health call of 73 s, VM clock jumps of 25-49 s, a commit-to-Kafka interval of 6.5 s in one run), which can exceed any bound.", "The commit time of the window is Debezium's source.ts_ms (container clock); the fence time is the lab's poll corrected by the measured clock offset (+-poll interval)."],
  async prepare(ctx) {
    ctx.ed.e10 = { stages: {} };
    // Which replica hosts the CDC consumer is decided by Kafka's group assignment: it is observed from the `applied`
    // counters around the creation record of the event, never assumed.
    const reps = ctx.cl.active(), c0 = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)));
    ctx.ev1 = await ctx.edEvent("E10 race", 50);
    const c1 = await Promise.all(reps.map((r) => cdcState(ctx.cfg, r)));
    const d = reps.map((r, i) => (c1[i]?.counters?.applied ?? 0) - (c0[i]?.counters?.applied ?? 0));
    const k = d.findIndex((n) => n > 0);
    ctx.ed.e10.consumer = k >= 0 && d.filter((n) => n > 0).length === 1 ? reps[k] : null;
    ctx.ed.e10.consumerDeltas = d;
    const want = ctx.params.gateOn === "consumer" ? ctx.ed.e10.consumer : (reps.find((r) => r !== ctx.ed.e10.consumer) ?? reps[0]);
    ctx.ed.e10.gateReplica = want ?? reps[0];
    ctx.tl(`CDC consumer observed on ${ctx.ed.e10.consumer?.name ?? "no replica (could not be identified)"}; reader A and the gate run on ${ctx.ed.e10.gateReplica.name} (${ctx.params.gateOn === "consumer" ? "the consumer's own JVM" : "the other JVM"})`);
    if (ctx.params.gateOn === "consumer" && !ctx.ed.e10.consumer) ctx.gap("the replica hosting the CDC consumer could not be identified; reader A ran on the first replica");
  },
  async warmup(ctx) { ctx.ed.e10.start = await ctx.ed.kafka.endOffsets(CDC_TOPIC); },
  async run(ctx) {
    const cl = ctx.cl, ev = ctx.ev1, x = ctx.ed.e10, r1 = x.gateReplica, seen = new Set(), seenAfterFence = new Set();
    const a = await cl.snapshot({ pk: false });
    let sampling = true, fenceLocal = null;
    const sampler = (async () => { while (sampling) { const s = await cl.state(r1, ev.id); if (s) { for (const k of [s.l1?.present && s.l1.revision != null ? `L1:${s.l1.revision}` : null, s.l2?.dataRevision != null ? `L2:${s.l2.dataRevision}` : null]) if (k) { seen.add(k); if (fenceLocal !== null && Date.now() > fenceLocal) seenAfterFence.add(k); } } await sleep(15); } })();
    await cl.arm(r1, ev.id); ctx.tl(`gate armed on ${r1.name}`);
    const tStart = Date.now();
    const readerA = cl.read(r1, ev.id);
    const got = await awaitState(ctx, r1, ev.id, (s) => s.gate?.reached === true, 15_000);
    x.loadedRevision = got?.state?.gate?.loadedRevision ?? null; x.pausedL1 = got?.state?.l1?.present ?? null; x.pausedL2 = got?.state?.l2?.dataRevision ?? null;
    ctx.tl(`reader A loaded revision ${x.loadedRevision} and is paused (${got ? "gate reached" : "GATE NOT REACHED"})`);
    x.cancelSentLocal = Date.now();
    x.cancelStatus = await ctx.cancelEvent(ev);
    x.cancelAckLocal = Date.now();
    x.pg = await ctx.ed.pgx.groupEvent(ev.id);
    ctx.tl(`revision 2 committed: cancel answered HTTP ${x.cancelStatus}; PostgreSQL revision ${x.pg?.revision}, status ${x.pg?.status}`);
    const fence = await until(async () => { const a1 = Date.now(); const s = await cl.state(r1, ev.id); const b1 = Date.now(); return (fenceOf(s) ?? 0) >= 2 && (s.l1?.watermark ?? 0) >= 2 ? { s, mid: (a1 + b1) / 2 } : null; }, { timeoutMs: FENCE_BOUND_MS, everyMs: 20, signal: ctx.signal });
    x.fence = fence?.value ?? null;
    x.fenceObservedLocal = fence ? fence.value.mid : null; fenceLocal = fence ? fence.value.mid : null;
    ctx.tl(`fence ${fence ? "advanced" : `DID NOT ADVANCE within ${FENCE_BOUND_MS / 1000} s`} (${fence ? Math.round(fence.value.mid - x.cancelSentLocal) : "n/a"} ms after the cancel request was sent)`);
    if (!x.fence) {
      // Diagnose before anything else changes: where did the record stop? (slot, consumer group, consumers' own counters)
      const [slot, grp, st] = await Promise.all([ctx.ed.pgx.slot("dbz_cache_slot", 60_000).catch(() => null), ctx.ed.kafka.describeGroup("cache-invalidation").catch(() => null), Promise.all(cl.active().map((r) => cdcState(ctx.cfg, r)))]);
      x.diag = { slotActive: slot?.active ?? null, slotLagBytes: slot?.lagBytes ?? null, groupLag: grp ? grp.rows.reduce((a1, r) => a1 + (r.lag ?? 0), 0) : null, members: grp ? new Set(grp.rows.map((r) => r.consumerId)).size : null, applied: st.map((c) => c?.counters?.applied ?? null) };
      ctx.ed.rec.notes.push(`The fence did not advance within ${FENCE_BOUND_MS / 1000} s. At that moment: slot dbz_cache_slot active=${x.diag.slotActive}, slot lag ${x.diag.slotLagBytes} bytes, consumer group lag ${x.diag.groupLag}, ${x.diag.members} consumer(s) in the group, applied counters per replica ${JSON.stringify(x.diag.applied)}.`);
      ctx.gap(`the fence did not advance within ${FENCE_BOUND_MS / 1000} s of the commit (slot active ${x.diag.slotActive}, group lag ${x.diag.groupLag}): the race was not exercised`);
    }
    await cl.release(r1, ev.id); ctx.tl("gate released: reader A resumes and attempts to populate revision 1");
    const aRes = await readerA;
    x.readerA = { status: aRes.status, body: aRes.json ? { status: aRes.json.status, id: aRes.json.id } : null, totalMs: Date.now() - tStart };
    await sleep(300, ctx.signal);
    const other = cl.active().find((r) => r !== r1), n1 = await cl.read(r1, ev.id), n2 = other ? await cl.read(other, ev.id) : null;
    x.next = { replica1: n1.json?.status ?? null, replica2: n2?.json?.status ?? null, readerReplica: r1.name, otherReplica: other?.name ?? null };
    x.final = await cl.state(r1, ev.id);
    x.join = await joinOnce(ctx, ev);
    sampling = false; await sampler;
    x.seen = [...seen]; x.seenAfterFence = [...seenAfterFence];
    const b = await cl.snapshot({ pk: false });
    x.delta = cl.delta(a, b);
    x.kafka = await cdcRecordsFor(ctx, ev.id, x.start);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e10, rec = ctx.ed.rec, d1 = x.delta?.per?.[x.gateReplica?.name], seen = x.seen ?? [];
    const v1 = seen.filter((s) => s.endsWith(":1"));
    const rev2 = (x.kafka?.records ?? []).map((r) => envelope(r)).filter((e) => e?.after?.revision === 2);
    const src = rev2[0]?.source?.ts_ms ?? null;
    const fenceSrv = x.fenceObservedLocal !== null && x.fenceObservedLocal !== undefined ? toServer(ctx, x.fenceObservedLocal) : null;
    const windowMs = src !== null && fenceSrv !== null ? Math.round(fenceSrv - src) : null;
    const lo = x.fenceObservedLocal != null ? Math.round(x.fenceObservedLocal - x.cancelAckLocal) : null, hi = x.fenceObservedLocal != null ? Math.round(x.fenceObservedLocal - x.cancelSentLocal) : null;
    rec.kpis.fenceAdvancements = x.fence ? 1 : 0; rec.kpis.staleRejected = d1?.fence.rejectedStale ?? null; rec.kpis.cdcCapturedEvents = rev2.length;
    rec.latencyMs.commitToFence = windowMs !== null ? { n: 1, p50: windowMs, p95: windowMs, p99: windowMs, max: windowMs } : null;
    rec.latencyMs.endToEnd = hi !== null ? { n: 1, p50: Math.round((lo + hi) / 2), p95: hi, p99: hi, max: hi } : null;
    rec.latencyMs.semantics = `commitToFence = THE ASYNCHRONOUS CONSISTENCY WINDOW of this run: the lab's first observation of the Redis fence at revision 2 and L1 watermark 2 (poll corrected by the measured clock offset ${ctx.ed.clock ? `${ctx.ed.clock.offsetMs} ms +-${ctx.ed.clock.uncertaintyMs}` : "(not measured, so not reported)"}) minus Debezium's source.ts_ms of the revision-2 record (the commit timestamp). endToEnd (single sample, shown as p50 = middle, p95/max = upper bound) = the same fence observation minus the moment the cancel request was sent (upper bound) / answered (lower bound: ${lo} ms) from the SAME lab clock, so it needs no offset. Poll granularity about 20-40 ms.`;
    rec.trace.push({ label: "race", eventId: ctx.ev1.id, notes: "reader A loaded revision 1 before the commit", stages: [
      stage("business_tx_commit", src, "Debezium source.ts_ms of the revision-2 record", `cancel answered HTTP ${x.cancelStatus}`), stage("kafka_record", rev2[0] ? (x.kafka.records.find((r) => envelope(r)?.after?.revision === 2)?.timestamp ?? null) : null, "Kafka record timestamp"),
      stage("fence_advanced", fenceSrv, "Redis fence poll, server-clock corrected", windowMs !== null ? `${windowMs} ms after the commit` : ""), stage("l1_invalidated", fenceSrv, "L1 watermark poll", "", { replica: x.gateReplica?.name })] });
    eov(ctx, "LOADED_REVISION", "1", `${x.loadedRevision}`); eov(ctx, "COMMITTED", "revision 2, CANCELLED", `${x.pg?.revision} ${x.pg?.status}`);
    eov(ctx, "WINDOW", "the fence advances after the commit (asynchronous)", windowMs !== null ? `${windowMs} ms (commit to fence)` : `between ${lo} and ${hi} ms after the cancel request (offset-free bounds)`);
    eov(ctx, "STALE_REJECTED", "1", `${d1?.fence.rejectedStale}`); eov(ctx, "ADMISSION", "409 CANCELLED", `${x.join?.status} ${x.join?.code ?? ""}`);
    ctx.ed.summary = `commit-to-fence window ${windowMs !== null ? `${windowMs} ms` : `${lo}..${hi} ms (bounds)`}; stale population rejected +${d1?.fence.rejectedStale}; revision 1 sampled ${v1.length} time(s)`;
    return [
      I("A_LOADED_V1", "Reader A loaded revision 1 and was paused", "gate reached with loaded revision 1; L1 and L2 empty while paused", `loaded revision ${x.loadedRevision}; L1 present ${x.pausedL1}; L2 revision ${x.pausedL2 ?? "none"}`, verdict(x.loadedRevision === 1 && x.pausedL1 === false && x.pausedL2 === null, x.loadedRevision == null), SRC.state),
      I("B_COMMITTED_V2", "Revision 2 committed", "PostgreSQL revision 2, status CANCELLED", `cancel HTTP ${x.cancelStatus}; revision ${x.pg?.revision}, status ${x.pg?.status}`, verdict(x.pg?.revision === 2 && x.pg?.status === "CANCELLED", !x.pg), SRC.pg),
      I("FENCE_ADVANCED_BY_CDC", "The fence advanced to 2 through CDC before A resumed", "fence 2 and watermark 2 observed while A was paused; a Kafka record with revision 2; relay processed 0", `fence ${x.fence ? "observed" : "NOT observed"} (L2 ${fenceOf(x.fence?.s) ?? "none"}, watermark ${x.fence?.s?.l1?.watermark ?? "none"}); Kafka revision-2 records ${rev2.length}; relay processed ${d1?.invalidation.processedRelay}; cdc processed counter delta ${x.delta?.total?.invalidation?.processedRelay === 0 ? "relay 0" : "relay > 0"}`, (!x.fence ? (rev2.length >= 1 ? "FAIL" : "INCONCLUSIVE") : verdict(rev2.length >= 1 && d1?.invalidation.processedRelay === 0, !x.kafka)), `${SRC.state}; ${SRC.kafka}`),
      I("STALE_POPULATION_REJECTED", "The population of revision 1 was rejected", "fence.rejected{stale_version} +1 on the replica where reader A ran", `rejected stale ${d1?.fence.rejectedStale}, total ${d1?.fence.rejectedTotal}; accepted ${d1?.fence.accepted}`, verdict(d1?.fence.rejectedStale === 1, !d1 || !x.fence), SRC.counters),
      I("OBSOLETE_NEVER_CACHED", "Revision 1 was never held by L1 or L2", "no sample showed revision 1 (~15 ms sampling), none after the fence advanced", `revisions observed: ${seen.join(", ") || "none"}; revision 1 after the fence: ${(x.seenAfterFence ?? []).filter((s) => s.endsWith(":1")).length} sample(s)`, verdict(v1.length === 0 && seen.length > 0, seen.length === 0), SRC.state),
      I("NEXT_READ_V2", "The next read returns revision 2", "CANCELLED on every replica; L1 and L2 revision 2", `reader A: ${x.readerA?.body?.status}; next read: ${x.next?.readerReplica} ${x.next?.replica1}, ${x.next?.otherReplica ?? "other"} ${x.next?.replica2 ?? "n/a"}; ${x.next?.readerReplica} L1 revision ${x.final?.l1?.revision}, L2 revision ${x.final?.l2?.dataRevision}`, verdict(x.next?.replica1 === "CANCELLED" && (x.next?.replica2 ?? "CANCELLED") === "CANCELLED" && x.final?.l1?.revision === 2 && x.final?.l2?.dataRevision === 2 && x.readerA?.body?.status === "CANCELLED", !x.final || !x.fence), SRC.http),
      I("ADMISSION_AUTHORITATIVE", "Admission refuses the cancelled event on its own authority", "409 CANCELLED", `join answered HTTP ${x.join?.status} ${x.join?.code ?? ""}`, verdict(x.join?.status === 409 && x.join?.code === "CANCELLED", !x.join), SRC.admission),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E11
export const E11 = {
  ...common, id: "E11", key: "cross-instance-invalidation", faults: [{ component: "redis", action: "Pub/Sub invalidation messages dropped on the replica that did not consume the record (phase 2)", mechanism: "lab-only invalidation-drop switch (/internal/perf-lab/cache/invalidation-drop), always restored" }], title: "Cross-instance invalidation", dashboard: "cachecdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-cdc"],
  pipelines: ["cdc-cache"], highlight: ["kafka", "consumer", "redis", "caffeine"],
  summary: "Both replicas hold the event in L1. After one committed change exactly ONE replica applies the Kafka record (shared consumer group) while BOTH L1 caches are invalidated (Pub/Sub fan-out). Then Pub/Sub delivery to the other replica is dropped and the anti-entropy sweep must still heal it within its bound.",
  architecture: "A Kafka consumer group gives each record to ONE member, but every replica has its own Caffeine. The consumer that receives the record advances the Redis fence and publishes on Pub/Sub; every replica's subscriber clears its own L1 (ADR-4). If a Pub/Sub message is lost, the L1Reconciler (every ~3 s) compares each cached entry with the Redis fence and evicts a stale one; the 15 s L1 TTL is the final bound. The experiment measures per-replica propagation times, proves the group semantics from the consumers' own `applied` counters, then drops Pub/Sub invalidations on the replica that did NOT consume the record and measures how long its L1 stays stale.",
  concepts: ["consumer group vs broadcast", "Pub/Sub fan-out", "anti-entropy sweep", "L1 TTL as the last bound"],
  params: [num("repeats", "Committed changes (phase 1)", 3, 1, 10, { unit: "changes" }), num("healBoundSec", "Sweep heal bound", 12, 5, 20, { unit: "s" })],
  presetSets: [{ label: "3 changes, 12 s bound", params: { repeats: 3, healBoundSec: 12 } }],
  invariants: meta([
    ["ONE_CONSUMER_APPLIES", "Exactly one replica applies each record", "applied delta = repeats on one replica, 0 on the other"],
    ["BOTH_L1_INVALIDATED", "Both replicas' L1 were invalidated", "each change observed on both replicas"],
    ["PUBSUB_REACHED_BOTH", "Pub/Sub delivered to both replicas", "pubsub processed delta >= repeats on each replica"],
    ["DROPPED_MESSAGE_MISSED", "The dropped replica really missed the message", "dropped-by-lab >= 1 on the victim"],
    ["SWEEP_HEALS", "The anti-entropy sweep healed the victim within its bound", "victim L1 invalidated within the bound, reconcile processed >= 1"],
    ["STALENESS_OBSERVED", "The victim served a stale L1 for a bounded time", "stale state observed, then healed"],
  ]),
  sourceFiles: [FILES.cdcConsumer, FILES.l1Reconciler, FILES.invalidateLua],
  tests: [TESTS.cdc],
  limitations: [...EVENT_LIMITATIONS, "The partition of an event key is fixed, so the same replica consumes every record of the event; the victim of phase 2 is the OTHER replica (the one whose own consumer did not receive the record), otherwise the replica would invalidate itself directly and nothing would be missed. A consumer-group rebalance during the run would change the assignment and is reported as a failed ONE_CONSUMER_APPLIES.", "Pub/Sub loss is SIMULATED at the victim's subscriber (lab switch); Redis and the consumer are untouched."],
  async prepare(ctx) { ctx.ed.e11 = { reps: [] }; ctx.ev1 = await ctx.edEvent("E11 cross instance", 50); },
  async warmup(ctx) { for (const r of ctx.cl.active()) await ctx.cl.read(r, ctx.ev1.id); },
  async run(ctx) {
    const x = ctx.ed.e11, ev = ctx.ev1, reps = ctx.cl.active(), [r1, r2] = reps;
    x.snap0 = await ctx.cl.snapshot({ pk: false });
    x.cdc0 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
    x.p0 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await promDigest(r)])));
    for (let i = 1; i <= ctx.params.repeats && !ctx.stopped; i++) {
      ctx.progress("RUNNING", i - 1, ctx.params.repeats + 1, `Phase 1: change ${i}`);
      const t = await touch(ctx, r1, ev.id);
      if (!t.ok) { ctx.gap(`touch ${i} failed`); break; }
      const conv = await observeConvergence(ctx, ev.id, t.revision);
      x.reps.push({ i, revision: t.revision, commit: t, conv, propagationMs: Object.fromEntries(Object.entries(conv.l1At).map(([n, v]) => [n, v === null ? null : Math.round(v - t.statementClockMs)])) });
      ctx.tl(`change ${i}: revision ${t.revision}; per-replica L1 propagation ${JSON.stringify(x.reps[x.reps.length - 1].propagationMs)} ms`);
      for (const r of reps) await ctx.cl.read(r, ev.id);
    }
    await sleep(800, ctx.signal);
    x.cdc1 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
    x.p1 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await promDigest(r)])));
    x.applied = Object.fromEntries(reps.map((r) => [r.name, (x.cdc1[r.name]?.counters?.applied ?? 0) - (x.cdc0[r.name]?.counters?.applied ?? 0)]));
    x.consumer = reps.find((r) => x.applied[r.name] > 0) ?? null;
    x.victim = reps.find((r) => x.applied[r.name] === 0) ?? null;

    // phase 2: Pub/Sub invalidations dropped at the victim; the sweep must heal it.
    if (!x.victim || !x.consumer) { ctx.gap("phase 2 skipped: the consuming replica could not be identified"); return; }
    ctx.progress("RUNNING", ctx.params.repeats, ctx.params.repeats + 1, `Phase 2: dropping Pub/Sub invalidations on ${x.victim.name}`);
    const other = x.consumer;
    for (const r of reps) await ctx.cl.read(r, ev.id);
    const warm = await ctx.cl.state(x.victim, ev.id);
    const a = await ctx.cl.snapshot({ pk: false });
    await ctx.cl.dropInvalidations(x.victim, 90);
    const t = await touch(ctx, other, ev.id);
    const oldRev = warm?.l1?.revision ?? null;
    const watch = { staleSeen: false, staleSeenMs: null, victimHealedAt: null, otherAt: null };
    const t0 = Date.now(), limit = (ctx.params.healBoundSec + 6) * 1000;
    while (Date.now() - t0 < limit && !ctx.stopped && watch.victimHealedAt === null) {
      const [sv, so] = await Promise.all([ctx.cl.state(x.victim, ev.id), ctx.cl.state(other, ev.id)]);
      const now = Date.now();
      if (watch.otherAt === null && (fenceOf(so) ?? 0) >= t.revision && l1Invalidated(so, t.revision)) watch.otherAt = now - t0;
      if ((fenceOf(sv) ?? 0) >= t.revision && sv?.l1?.present && (sv.l1.revision ?? 0) < t.revision) { watch.staleSeen = true; watch.staleSeenMs = now - t0; }
      if ((fenceOf(sv) ?? 0) >= t.revision && l1Invalidated(sv, t.revision) && watch.otherAt !== null) watch.victimHealedAt = now - t0;
      await sleep(100, ctx.signal);
    }
    x.phase2 = { revision: t.revision, oldRev, warm, watch, healMs: watch.victimHealedAt, other: other.name, victim: x.victim.name };
    await ctx.cl.dropInvalidations(x.victim, 0);
    const b = await ctx.cl.snapshot({ pk: false });
    x.phase2.delta = ctx.cl.delta(a, b);
    ctx.tl(`phase 2: ${x.victim.name} stale ${watch.staleSeen ? "observed" : "NOT observed"}; healed after ${watch.victimHealedAt ?? "no"} ms`);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e11, rec = ctx.ed.rec, reps = ctx.cl.active(), N = ctx.params.repeats, p2 = x.phase2;
    const allApplied = Object.values(x.applied ?? {}).reduce((a, b) => a + b, 0);
    const pubsub = Object.fromEntries(reps.map((r) => [r.name, (x.p1?.[r.name]?.processedPubsub ?? null) !== null && x.p0?.[r.name]?.processedPubsub !== null ? x.p1[r.name].processedPubsub - x.p0[r.name].processedPubsub : null]));
    const prop = x.reps.flatMap((r) => Object.values(r.propagationMs).filter((v) => v !== null));
    const victimDelta = p2?.delta?.per?.[p2.victim];
    rec.kpis.cdcCapturedEvents = allApplied; rec.kpis.fenceAdvancements = x.reps.filter((r) => r.conv.fenceAt !== null).length;
    rec.latencyMs.endToEnd = lat(prop);
    rec.latencyMs.semantics = `endToEnd = per replica: the lab's first observation of the fence at the revision AND that replica's L1 invalidated (poll time corrected by the measured clock offset ${ctx.ed.clock ? `${ctx.ed.clock.offsetMs} ms +-${ctx.ed.clock.uncertaintyMs}` : "(not measured)"}) minus the statement clock of the UPDATE; one sample per replica per change. Poll granularity about 25-60 ms. The phase-2 heal time is measured with the lab clock only (from just before the commit request to the first poll showing the victim's L1 invalidated; includes the request time).`;
    x.reps.forEach((r, i) => { if (i === 0) rec.trace.push({ label: "change-1", eventId: ctx.ev1.id, notes: `handled by ${x.consumer?.name ?? "unknown"}`, stages: [stage("business_tx_commit", r.commit.statementClockMs, "PostgreSQL clock_timestamp()"), stage("fence_advanced", r.conv.fenceAt, "Redis fence poll, server-clock corrected"), ...Object.entries(r.conv.l1At).map(([n, v]) => stage("l1_invalidated", v, "state endpoint poll, server-clock corrected", "", { replica: n }))] }); });
    if (p2) rec.trace.push({ label: "phase-2 dropped Pub/Sub", eventId: ctx.ev1.id, notes: `victim ${p2.victim}`, stages: [stage("l1_invalidated", p2.healMs !== null ? Date.now() : null, "state endpoint poll (lab clock)", `healed ${p2.healMs} ms after the commit request; sweep processed ${victimDelta?.invalidation.processedReconcile}`, { replica: p2.victim })] });
    rec.series.push({ name: "propagationMs", unit: "ms", points: x.reps.flatMap((r) => Object.entries(r.propagationMs).filter(([, v]) => v !== null).map(([n, v]) => [iso(r.commit.statementClockMs), v, n])), source: "lab poll minus statement clock" });
    eov(ctx, "APPLIED", `${N} on exactly one replica`, JSON.stringify(x.applied)); eov(ctx, "PUBSUB", `>= ${N} on each replica`, JSON.stringify(pubsub));
    eov(ctx, "HEAL", `within ${ctx.params.healBoundSec} s`, p2 ? `${p2.healMs} ms (sweep processed ${victimDelta?.invalidation.processedReconcile}, dropped by lab ${victimDelta?.invalidation.droppedByLab}, stale observed ${p2.watch.staleSeen})` : "phase 2 not run");
    ctx.ed.summary = `applied ${JSON.stringify(x.applied)}; L1 propagation ${rec.latencyMs.endToEnd ? `p50 ${rec.latencyMs.endToEnd.p50} ms, max ${rec.latencyMs.endToEnd.max} ms` : "n/a"}; dropped-Pub/Sub victim healed after ${p2?.healMs ?? "n/a"} ms`;
    const n = x.reps.length;
    return [
      I("ONE_CONSUMER_APPLIES", "Exactly one replica applies each record", `applied delta ${N} on one replica, 0 on the other`, JSON.stringify(x.applied), allApplied === N && Object.values(x.applied).filter((v) => v > 0).length === 1 ? "PASS" : allApplied > N ? "INCONCLUSIVE" : "FAIL", SRC.counters),
      I("BOTH_L1_INVALIDATED", "Both replicas' L1 were invalidated", "every change observed on both replicas", `${x.reps.filter((r) => Object.values(r.conv.l1At).every((v) => v !== null)).length}/${N} changes on ${reps.length} replicas`, verdict(n === N && x.reps.every((r) => Object.values(r.conv.l1At).every((v) => v !== null)), n === 0), SRC.state),
      I("PUBSUB_REACHED_BOTH", "Pub/Sub delivered to both replicas", `pubsub processed delta >= ${N} on each replica`, JSON.stringify(pubsub), verdict(Object.values(pubsub).every((v) => v !== null && v >= N), Object.values(pubsub).some((v) => v === null)), SRC.counters),
      I("DROPPED_MESSAGE_MISSED", "The dropped replica really missed the message", "dropped-by-lab >= 1 on the victim", p2 ? `${p2.victim}: dropped by lab ${victimDelta?.invalidation.droppedByLab}, pubsub processed ${victimDelta?.invalidation.processedPubsub}` : "phase 2 not run", p2 ? verdict((victimDelta?.invalidation.droppedByLab ?? 0) >= 1 && (victimDelta?.invalidation.processedPubsub ?? 0) === 0) : "INCONCLUSIVE", SRC.counters),
      I("SWEEP_HEALS", "The anti-entropy sweep healed the victim within its bound", `victim L1 invalidated within ${ctx.params.healBoundSec} s; reconcile processed >= 1`, p2 ? `healed after ${p2.healMs} ms; reconcile processed ${victimDelta?.invalidation.processedReconcile}` : "phase 2 not run", p2 ? verdict(p2.healMs !== null && p2.healMs <= ctx.params.healBoundSec * 1000 && (victimDelta?.invalidation.processedReconcile ?? 0) >= 1) : "INCONCLUSIVE", `${SRC.state}; ${SRC.counters}`),
      I("STALENESS_OBSERVED", "The victim served a stale L1 for a bounded time", "stale entry observed, then healed", p2 ? `stale ${p2.watch.staleSeen ? `observed at ${p2.watch.staleSeenMs} ms` : "not observed"}; healed ${p2.healMs} ms` : "phase 2 not run", p2 ? (p2.watch.staleSeen && p2.healMs !== null ? "PASS" : p2.healMs !== null ? "INCONCLUSIVE" : "FAIL") : "INCONCLUSIVE", SRC.state),
    ];
  },
};
