// E01-E03: the CDC path end to end, a rolled-back transaction, atomic outbox delivery.
import { num } from "../lib/params.js";
import { lat, stage, iso, cdcState, promDigest, isolatedTimerMs, fenceOf, until } from "../lib/events/helpers.js";
import { sleep } from "../lib/env.js";
import { I, SRC, FILES, TESTS, EVENT_LIMITATIONS, meta, verdict, eov, touch, observeConvergence, cdcRecordsFor, envelope, CDC_TOPIC, REG_TOPIC } from "./events-common.js";

const common = { kind: "events", group: "events" };

// ------------------------------------------------------------------------------------------------ E01
export const E01 = {
  ...common, id: "E01", key: "cdc-smoke", title: "End-to-end CDC smoke", dashboard: "cachecdc", needs: ["kafka", "connect", "replicas2", "cdc"], streaming: ["cache-cdc"],
  pipelines: ["cdc-cache"], highlight: ["postgres", "wal", "debezium", "kafka", "consumer", "redis", "caffeine"],
  summary: "A committed change to a synthetic event travels PostgreSQL WAL -> Debezium -> Kafka -> cache consumer -> Redis fence -> both replicas' Caffeine. Each hop is observed independently and the commit-to-fence interval is measured.",
  architecture: "The cache no longer polls a table: Debezium reads the WAL of group_events and publishes one change record per committed row change to otc.public.group_events (key = event id). One member of the consumer group cache-invalidation receives each record, advances the monotonic Redis fence (rc-invalidate.lua), removes an older L2 entry and publishes on Pub/Sub, so every replica clears its own L1. The experiment commits a metadata change through a lab endpoint (UPDATE ... RETURNING clock_timestamp()) and then verifies every hop from its own source: PostgreSQL (revision), Kafka (the record with that revision and Debezium's source.ts_ms), the consumer counters (exactly one replica applied it), Redis (fence) and both replicas' L1.",
  concepts: ["Debezium CDC", "WAL", "Kafka consumer group", "version fence", "Pub/Sub fan-out", "asynchronous consistency"],
  params: [num("repeats", "Committed changes", 5, 1, 20, { unit: "changes", presets: [1, 5, 10] })],
  presetSets: [{ label: "5 changes", params: { repeats: 5 } }, { label: "single", params: { repeats: 1 } }],
  invariants: meta([
    ["DB_REVISION_ADVANCED", "PostgreSQL revision advanced once per change", "revision = 1 + repeats"],
    ["DEBEZIUM_OBSERVED", "Debezium published every change", "one Kafka record per revision 2..1+repeats for this event key"],
    ["CONSUMED_ONCE", "The consumer group applied each change exactly once", "sum of `applied` deltas = repeats, all on one replica"],
    ["FENCE_ADVANCED", "The Redis fence reached every revision", "L2 fence = final revision; observed after every change"],
    ["BOTH_L1_INVALIDATED", "Both replicas' L1 were invalidated", "each change observed on replica-1 and replica-2"],
    ["NO_CONSUMER_ERRORS", "No record was dead-lettered or invalid", "deadLettered and invalid deltas = 0"],
    ["BOUNDED_CONVERGENCE", "Every change converged within the 20 s bound", "no timeout"],
  ]),
  sourceFiles: [FILES.cdcConsumer, FILES.cdcParser, FILES.invalidateLua, FILES.connectors, FILES.labController],
  tests: [TESTS.cdc, TESTS.lab],
  limitations: [...EVENT_LIMITATIONS, "Timestamp semantics: source.ts_ms is the commit timestamp reported by the PostgreSQL decoder; ts_ms is the connector clock when it processed the record; the Kafka record timestamp is the producer's create time (Kafka Connect). The two application timers (otc.cdc.latency.commit_to_received / commit_to_fence) subtract source.ts_ms from the consumer JVM clock. They are used only when exactly one sample was added during the change (an isolated sample); otherwise the value is reported as not measured."],
  async prepare(ctx) { ctx.ed.e01 = { reps: [] }; ctx.ev1 = await ctx.edEvent("E01 cdc smoke", 50); },
  async warmup(ctx) {
    for (const r of ctx.cl.active()) await ctx.cl.read(r, ctx.ev1.id);
    ctx.ed.e01.start = await ctx.ed.kafka.endOffsets(CDC_TOPIC);
    ctx.ed.e01.before = await ctx.ed.pgx.groupEvent(ctx.ev1.id);
    ctx.tl(`event ${ctx.ev1.id} created and warm in both replicas; PostgreSQL revision ${ctx.ed.e01.before?.revision}; Kafka start offsets ${JSON.stringify(ctx.ed.e01.start)}`);
  },
  async run(ctx) {
    const x = ctx.ed.e01, ev = ctx.ev1, reps = ctx.cl.active();
    x.cdc0 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
    for (let i = 1; i <= ctx.params.repeats && !ctx.stopped; i++) {
      ctx.progress("RUNNING", i - 1, ctx.params.repeats, `Committing change ${i}`);
      const p0 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await promDigest(r)])));
      const c0 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
      const t = await touch(ctx, reps[0], ev.id);
      if (!t.ok) { ctx.gap(`touch ${i} failed (HTTP ${t.status})`); break; }
      const conv = await observeConvergence(ctx, ev.id, t.revision);
      await sleep(900, ctx.signal);
      const p1 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await promDigest(r)])));
      const c1 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
      const applied = Object.fromEntries(reps.map((r) => [r.name, (c1[r.name]?.counters?.applied ?? 0) - (c0[r.name]?.counters?.applied ?? 0)]));
      const handler = reps.find((r) => applied[r.name] === 1)?.name ?? null;
      const rep = {
        i, revision: t.revision, commit: { statementClockMs: t.statementClockMs, afterCommitMs: t.afterCommitMs }, conv, applied, handler,
        timers: handler ? { commitToReceivedMs: isolatedTimerMs(p0[handler], p1[handler], "commitToReceived"), commitToFenceMs: isolatedTimerMs(p0[handler], p1[handler], "commitToFence") } : { commitToReceivedMs: null, commitToFenceMs: null },
        invalidationLagMs: Object.fromEntries(reps.map((r) => [r.name, isolatedTimerMs(p0[r.name], p1[r.name], "invalidationLag")])),
        dltDelta: reps.reduce((a, r) => a + ((c1[r.name]?.counters?.deadLettered ?? 0) - (c0[r.name]?.counters?.deadLettered ?? 0)), 0),
        invalidDelta: reps.reduce((a, r) => a + ((c1[r.name]?.counters?.invalid ?? 0) - (c0[r.name]?.counters?.invalid ?? 0)), 0),
      };
      x.reps.push(rep);
      ctx.tl(`change ${i}: committed revision ${t.revision}; fence ${conv.converged ? "advanced" : "NOT advanced"}; applied by ${handler ?? "unknown"} (${JSON.stringify(applied)})`);
      for (const r of reps) await ctx.cl.read(r, ev.id);   // warm both L1 again for the next change
    }
    ctx.progress("RUNNING", ctx.params.repeats, ctx.params.repeats, "Reading Kafka and PostgreSQL evidence");
    x.db = await ctx.ed.pgx.groupEvent(ev.id);
    x.cache = await ctx.ed.pgx.cacheOutboxByEvent(ev.id);
    x.kafka = await cdcRecordsFor(ctx, ev.id, x.start);
    x.finalStates = await Promise.all(reps.map((r) => ctx.cl.state(r, ev.id)));
    x.cdc1 = Object.fromEntries(await Promise.all(reps.map(async (r) => [r.name, await cdcState(ctx.cfg, r)])));
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e01, n = x.reps.length, reps = ctx.cl.active(), rec = ctx.ed.rec, N = ctx.params.repeats;
    const byRev = new Map();
    for (const r of x.kafka?.records ?? []) { const e = envelope(r); const rev = e?.after?.revision; if (rev !== undefined && rev !== null) { if (!byRev.has(rev)) byRev.set(rev, []); byRev.get(rev).push({ r, e }); } }
    const chains = [];
    const commitToCdc = [], cdcToKafka = [], commitToKafka = [], kToC = [], c2f = [], e2e = [], skew = [];
    for (const rep of x.reps) {
      const k = byRev.get(rep.revision)?.[0] ?? null;
      const src = k?.e?.source?.ts_ms ?? null, cdcTs = k?.e?.ts_ms ?? null, kTs = k?.r?.timestamp ?? null;
      if (src !== null && cdcTs !== null) commitToCdc.push(cdcTs - src);
      if (cdcTs !== null && kTs !== null) cdcToKafka.push(kTs - cdcTs);
      if (src !== null && kTs !== null) commitToKafka.push(kTs - src);
      if (src !== null) skew.push(src - rep.commit.statementClockMs);
      if (rep.timers.commitToReceivedMs !== null && src !== null && kTs !== null) kToC.push(rep.timers.commitToReceivedMs - (kTs - src));
      if (rep.timers.commitToFenceMs !== null) c2f.push(rep.timers.commitToFenceMs);
      const l1s = Object.values(rep.conv.l1At);
      const lastL1 = l1s.every((v) => v !== null) ? Math.max(...l1s) : null;
      const done = rep.conv.fenceAt !== null && lastL1 !== null ? Math.max(rep.conv.fenceAt, lastL1) : null;
      if (done !== null) e2e.push(done - rep.commit.statementClockMs);
      chains.push({ rep, k, src, cdcTs, kTs, done });
    }
    rec.kpis.cdcCapturedEvents = [...byRev.keys()].filter((v) => v >= 2).length;
    rec.kpis.fenceAdvancements = x.reps.filter((r) => r.conv.fenceAt !== null).length;
    rec.kpis.physicalKafkaRecords = [...byRev.entries()].filter(([v]) => v >= 2).reduce((a, [, l]) => a + l.length, 0);
    rec.latencyMs.commitToCdc = lat(commitToCdc); rec.latencyMs.cdcToKafka = lat(cdcToKafka); rec.latencyMs.kafkaToConsumer = lat(kToC);
    rec.latencyMs.commitToFence = lat(c2f); rec.latencyMs.endToEnd = lat(e2e);
    rec.latencyMs.semantics = `commitToCdc = Debezium envelope ts_ms - source.ts_ms (connector processing time after the commit timestamp); cdcToKafka = Kafka record timestamp - envelope ts_ms; kafkaToConsumer = (application timer commit_to_received) - (record timestamp - source.ts_ms), only for isolated single-sample timers; commitToFence = application timer commit_to_fence (consumer JVM clock at fence advance - source.ts_ms), isolated single samples only; endToEnd = the time the LAB first observed the Redis fence at the revision AND both replicas' L1 invalidated (lab-host poll time corrected by the measured clock offset ${ctx.ed.clock ? `${ctx.ed.clock.offsetMs} ms +-${ctx.ed.clock.uncertaintyMs}` : "(not measured, so endToEnd is not reported)"}) minus the statement clock of the UPDATE (a lower bound of the commit, error well under a millisecond for an autocommit statement). Polling granularity about 25-60 ms. source.ts_ms minus the statement clock was ${skew.length ? `${Math.min(...skew)}..${Math.max(...skew)} ms` : "not measured"} (a sanity check of the clock alignment).`;
    const c = chains[0];
    if (c) rec.trace.push({ label: "change-1", eventId: ctx.ev1.id, notes: `revision ${c.rep.revision}; handled by ${c.rep.handler}`, stages: [
      stage("business_tx_commit", c.rep.commit.statementClockMs, "PostgreSQL clock_timestamp() of the UPDATE (lower bound of the commit)", `afterCommit ${iso(c.rep.commit.afterCommitMs)}`),
      stage("outbox_row", null, "unavailable", "the CDC path reads the WAL of group_events; no outbox row is involved"),
      stage("cdc_captured", c.cdcTs, "Debezium envelope ts_ms (connector processing time)", c.src !== null ? `source.ts_ms (commit) ${iso(c.src)}` : ""),
      stage("kafka_record", c.kTs, "Kafka record timestamp"),
      stage("consumer_received", c.src !== null && c.rep.timers.commitToReceivedMs !== null ? c.src + c.rep.timers.commitToReceivedMs : null, "derived: source.ts_ms + application timer commit_to_received (isolated sample)"),
      stage("fence_advanced", c.rep.conv.fenceAt, "Redis fence poll (lab state endpoint), server-clock corrected"),
      ...Object.entries(c.rep.conv.l1At).map(([name, v]) => stage("l1_invalidated", v, "state endpoint poll, server-clock corrected", "", { replica: name })),
    ] });
    eov(ctx, "DB_REVISION", `${1 + N}`, `${x.db?.revision}`);
    eov(ctx, "KAFKA_RECORDS", `${N} update records with revisions 2..${1 + N}`, `${rec.kpis.cdcCapturedEvents} distinct revisions >= 2, ${rec.kpis.physicalKafkaRecords} physical records`);
    eov(ctx, "CONSUMED_ONCE", `applied delta ${N} on exactly one replica`, JSON.stringify(reps.map((r) => [r.name, (x.cdc1[r.name]?.counters?.applied ?? 0) - (x.cdc0[r.name]?.counters?.applied ?? 0)])));
    eov(ctx, "FENCE", `${1 + N}`, `${Math.max(...x.finalStates.map((s) => fenceOf(s) ?? 0))}`);
    ctx.ed.summary = `${n}/${N} changes: end-to-end ${rec.latencyMs.endToEnd ? `p50 ${rec.latencyMs.endToEnd.p50} ms, max ${rec.latencyMs.endToEnd.max} ms` : "not measured"}; commit-to-Kafka ${commitToKafka.length ? `p50 ${lat(commitToKafka).p50} ms` : "n/a"}`;
    rec.series.push({ name: "commitToKafkaMs", unit: "ms", points: chains.filter((c2) => c2.src !== null && c2.kTs !== null).map((c2) => [iso(c2.kTs), c2.kTs - c2.src]), source: "Kafka record timestamp - source.ts_ms" });

    const dbRev = x.db?.revision;
    const applied = reps.map((r) => ({ name: r.name, d: (x.cdc1[r.name]?.counters?.applied ?? 0) - (x.cdc0[r.name]?.counters?.applied ?? 0) }));
    const totalApplied = applied.reduce((a, b) => a + b.d, 0), handlers = applied.filter((a) => a.d > 0);
    const revs = [...byRev.keys()].filter((v) => v >= 2).sort((a, b) => a - b);
    const want = Array.from({ length: N }, (_, i) => i + 2);
    const finalFence = Math.max(0, ...x.finalStates.map((s) => fenceOf(s) ?? 0));
    const dlt = x.reps.reduce((a, r) => a + r.dltDelta + r.invalidDelta, 0);
    return [
      I("DB_REVISION_ADVANCED", "PostgreSQL revision advanced once per change", `revision ${1 + N}`, `revision ${dbRev}; ${n} change(s) committed`, verdict(dbRev === 1 + N && n === N, dbRev === undefined), SRC.pg),
      I("DEBEZIUM_OBSERVED", "Debezium published every change", `one Kafka record per revision ${want[0]}..${want[want.length - 1]}`, `revisions on ${CDC_TOPIC}: ${revs.join(", ") || "none"}; ${rec.kpis.physicalKafkaRecords} physical record(s); partition ${x.kafka?.partition} (murmur2 of the key)`, verdict(want.every((v) => byRev.has(v)), !x.kafka), SRC.kafka),
      I("CONSUMED_ONCE", "The consumer group applied each change exactly once", `sum of applied deltas ${N}, one replica`, `applied by replica: ${applied.map((a) => `${a.name} +${a.d}`).join(", ")}`, totalApplied === N && handlers.length === 1 ? "PASS" : totalApplied > N ? "INCONCLUSIVE" : "FAIL", SRC.counters),
      I("FENCE_ADVANCED", "The Redis fence reached every revision", `L2 fence ${1 + N}; observed after each change`, `final fence ${finalFence}; observed ${rec.kpis.fenceAdvancements}/${N}`, verdict(finalFence === 1 + N && rec.kpis.fenceAdvancements === N, n === 0), SRC.state),
      I("BOTH_L1_INVALIDATED", "Both replicas' L1 were invalidated", "every change observed on both replicas", `${x.reps.filter((r) => Object.values(r.conv.l1At).every((v) => v !== null)).length}/${N} changes observed on ${reps.length} replicas`, verdict(n === N && x.reps.every((r) => Object.values(r.conv.l1At).every((v) => v !== null)), n === 0), SRC.state),
      I("NO_CONSUMER_ERRORS", "No record was dead-lettered or invalid", "0", `${dlt} dead-lettered or invalid record(s) during the run`, verdict(dlt === 0), SRC.counters),
      I("BOUNDED_CONVERGENCE", "Every change converged within the 20 s bound", "no timeout", `${x.reps.filter((r) => r.conv.converged).length}/${n} converged; slowest ${Math.max(0, ...x.reps.map((r) => r.conv.observedMs))} ms`, verdict(n === N && x.reps.every((r) => r.conv.converged), n === 0), SRC.state),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E02
export const E02 = {
  ...common, id: "E02", key: "rollback-transaction", faults: [{ component: "postgres", action: "transaction rolled back after an update and an outbox insert, held open up to 5 s", mechanism: "POST /internal/perf-lab/events/rollback-tx on the activity-service (lab endpoint; synthetic ED- event only)" }], title: "Rolled-back transaction publishes nothing", dashboard: "cdc", needs: ["kafka", "connect", "notif", "replicas2", "cdc"], streaming: ["cache-cdc", "outbox-cdc", "notif-consumer"],
  pipelines: ["cdc-cache", "domain-outbox"], highlight: ["postgres", "wal", "debezium", "kafka"],
  summary: "A transaction changes an event and inserts an outbox row, is held open, then ROLLS BACK. For a bounded observation window nothing may appear: no database change, no outbox row, no Kafka record, no downstream effect. A control commit proves the pipeline was alive during the window.",
  architecture: "Debezium reads only COMMITTED changes from the WAL: the logical decoder reassembles a transaction and emits it at commit, and a rolled-back transaction is discarded. That is why a transactional outbox cannot publish an event for work that was never committed, unlike a direct publish to Kafka. The lab endpoint opens a transaction, updates a synthetic event's title and inserts a registration_domain_outbox row for a random aggregate, holds it open (invisible to other sessions), then rolls back. The window length is a parameter; a longer window costs time and gives a stronger negative statement, but a negative observation is never proof of absence beyond that window.",
  concepts: ["transactional outbox", "logical decoding emits committed transactions only", "negative evidence needs a control"],
  params: [num("windowSec", "Observation window", 20, 5, 120, { unit: "s", presets: [10, 20, 60] }), num("holdMs", "Hold the transaction open", 2500, 0, 5000, { unit: "ms", step: 100 })],
  presetSets: [{ label: "20 s window", params: { windowSec: 20, holdMs: 2500 } }],
  invariants: meta([
    ["NOT_VISIBLE_WHILE_OPEN", "The open transaction is invisible to other sessions", "revision 1 and no outbox row while held"],
    ["NO_EVENT_FOR_ROLLBACK", "Nothing was published for the rollback", "no outbox row, no Kafka record on events.Registration, no downstream intent"],
    ["DB_UNCHANGED", "The database is unchanged after the rollback", "revision 1, title unchanged"],
    ["NO_CDC_FOR_ROLLBACK", "No change record for the rolled-back update", "exactly one revision-2 record: the control commit"],
    ["PIPELINE_ALIVE", "The pipeline was alive during the window", "control commit reached the Redis fence within the window"],
  ]),
  sourceFiles: [FILES.labController, FILES.v5, FILES.recorder, FILES.outboxConnector],
  tests: [TESTS.lab, TESTS.events],
  limitations: [...EVENT_LIMITATIONS, "The observation is bounded by `windowSec`: nothing appearing within it is evidence, not a proof that nothing could ever appear. The control commit shares the same stream (same connector, same topic) as the rolled-back change.", "The rolled-back transaction and the control commit both use revision 2 for the same event (the rollback restores revision 1), so they are told apart by their number of records (exactly one) and by the absence of any outbox, registration or downstream trace of the rollback."],
  async prepare(ctx) { ctx.ed.e02 = {}; ctx.ev1 = await ctx.edEvent("E02 rollback", 50); },
  async warmup(ctx) {
    const x = ctx.ed.e02;
    x.cdcStart = await ctx.ed.kafka.endOffsets(CDC_TOPIC);
    x.regStart = await ctx.ed.kafka.endOffsets(REG_TOPIC);
    x.before = await ctx.ed.pgx.groupEvent(ctx.ev1.id);
    x.tables0 = await ctx.ed.pgx.tableCounts();
  },
  async run(ctx) {
    const x = ctx.ed.e02, ev = ctx.ev1, r1 = ctx.cl.replicas[0], key = ctx.cfg.faultKey;
    const hold = ctx.params.holdMs;
    const call = fetch(`${r1.url}/internal/perf-lab/events/rollback-tx?id=${ev.id}&holdMs=${hold}`, { method: "POST", headers: { "X-Perf-Lab-Key": key }, signal: AbortSignal.timeout(30_000) }).then((r) => r.json());
    await sleep(Math.min(700, hold / 2 + 200), ctx.signal);
    if (hold >= 600) x.during = { group: await ctx.ed.pgx.groupEvent(ev.id), outbox: null };
    x.rb = await call;
    ctx.tl(`rollback-tx returned: updatedRows ${x.rb.updatedRows}, revision inside ${x.rb.revisionInsideTransaction}, outbox rows inside ${x.rb.outboxRowsInsideTransaction}, outbox rows after ${x.rb.outboxRowsAfterRollback}, revision after ${x.rb.revisionAfterRollback}`);
    if (x.during) x.during.outbox = await ctx.ed.pgx.outboxCountForAggregate(x.rb.aggregateId);
    const windowMs = ctx.params.windowSec * 1000, tw0 = Date.now();
    ctx.ed.rec.observationWindow = { seconds: ctx.params.windowSec, reason: "bounded wait: nothing should appear for the rolled-back transaction; a control commit proves the pipeline was alive" };
    await sleep(Math.min(3000, windowMs / 4), ctx.signal);
    x.control = await touch(ctx, r1, ev.id);
    ctx.tl(`control commit: revision ${x.control.revision}`);
    x.controlConv = x.control.ok ? await observeConvergence(ctx, ev.id, x.control.revision, { timeoutMs: Math.max(5000, windowMs - (Date.now() - tw0)) }) : null;
    while (Date.now() - tw0 < windowMs && !ctx.stopped) {
      ctx.progress("RUNNING", Math.round((Date.now() - tw0) / 1000), ctx.params.windowSec, "Observing the window");
      await sleep(1000, ctx.signal);
    }
    x.windowMs = Date.now() - tw0;
    x.after = await ctx.ed.pgx.groupEvent(ev.id);
    x.outboxAfter = await ctx.ed.pgx.outboxCountForAggregate(x.rb.aggregateId);
    x.groupOutbox = await ctx.ed.pgx.outboxByGroupEvent(ev.id);
    x.intents = await ctx.ed.pgx.intentsByGroupEvent(ev.id);
    x.projection = await ctx.ed.pgx.projectionByGroupEvent(ev.id);
    x.cdcEnd = await ctx.ed.kafka.endOffsets(CDC_TOPIC);
    x.regEnd = await ctx.ed.kafka.endOffsets(REG_TOPIC);
    x.cdcRecs = (await ctx.ed.kafka.readRange(CDC_TOPIC, x.cdcStart, x.cdcEnd)).filter((r) => r.key.includes(ev.id));
    x.regRecs = await ctx.ed.kafka.readRange(REG_TOPIC, x.regStart, x.regEnd);
    x.tables1 = await ctx.ed.pgx.tableCounts();
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e02, ev = ctx.ev1, rec = ctx.ed.rec;
    const regForAgg = (x.regRecs ?? []).filter((r) => r.key === x.rb?.aggregateId || r.value.includes(x.rb?.aggregateId) || r.value.includes(ev.id));
    const rev2 = (x.cdcRecs ?? []).filter((r) => envelope(r)?.after?.revision === 2);
    rec.kpis.committedOutboxRows = x.groupOutbox?.length ?? null;
    rec.kpis.physicalKafkaRecords = regForAgg.length;
    rec.kpis.cdcCapturedEvents = rev2.length;
    rec.kpis.inboxRows = x.tables1 && x.tables0 ? x.tables1.inboxRows - x.tables0.inboxRows : null;
    rec.kpis.fenceAdvancements = x.controlConv?.fenceAt ? 1 : 0;
    rec.latencyMs.semantics = "no latency measured in this experiment (negative-evidence experiment)";
    rec.trace.push({ label: "rolled-back-transaction", eventId: x.rb?.aggregateId ?? null, notes: "rolled back: expected to leave no trace", stages: [
      stage("business_tx_commit", null, "unavailable", "the transaction never committed"),
      stage("outbox_row", null, "unavailable", `outbox rows for the aggregate after the rollback: ${x.outboxAfter}`),
      stage("kafka_record", null, "unavailable", `Kafka records for the aggregate or group event: ${regForAgg.length}`),
    ] });
    eov(ctx, "OUTBOX_ROWS", "0 for the rolled-back aggregate", `${x.outboxAfter}`);
    eov(ctx, "KAFKA_RECORDS_REGISTRATION", "0 records mentioning the aggregate or the group event", `${regForAgg.length}`);
    eov(ctx, "DB_REVISION", "control commit only: 2", `${x.after?.revision}`);
    eov(ctx, "CDC_REVISION_2_RECORDS", "exactly 1 (the control)", `${rev2.length}`);
    ctx.ed.summary = `window ${Math.round((x.windowMs ?? 0) / 1000)} s: outbox rows ${x.outboxAfter}, Kafka records ${regForAgg.length}, revision-2 CDC records ${rev2.length}; control fence ${x.controlConv?.fenceAt ? "advanced" : "NOT advanced"}`;
    const titleOk = Boolean(x.before?.title) && x.rb?.revisionAfterRollback === 1 && !(x.after?.title ?? "").includes("[rollback ");
    return [
      I("NOT_VISIBLE_WHILE_OPEN", "The open transaction is invisible to other sessions", "revision 1 and no outbox row while held", x.during ? `while held: revision ${x.during.group?.revision}, outbox rows ${x.during.outbox}` : "hold too short to sample (holdMs < 600)", x.during ? verdict(x.during.group?.revision === 1 && x.during.outbox === 0) : "NOT RUN", SRC.pg),
      I("NO_EVENT_FOR_ROLLBACK", "Nothing was published for the rollback", "no outbox row, no Kafka record on events.Registration, no downstream intent or projection", `outbox rows ${x.outboxAfter} (group event ${x.groupOutbox?.length}); Kafka records ${regForAgg.length}; intents ${x.intents?.rows}; projections ${x.projection?.length}; inside the transaction the outbox had ${x.rb?.outboxRowsInsideTransaction} row(s), after the rollback ${x.rb?.outboxRowsAfterRollback}`, verdict(x.outboxAfter === 0 && x.groupOutbox?.length === 0 && regForAgg.length === 0 && x.intents?.rows === 0 && x.projection?.length === 0 && x.rb?.outboxRowsInsideTransaction === 1, x.outboxAfter === undefined), `${SRC.pg}; ${SRC.kafka}`),
      I("DB_UNCHANGED", "The database is unchanged after the rollback", "revision 1 right after the rollback, title without the rollback marker", `revision right after rollback ${x.rb?.revisionAfterRollback}; title marker absent: ${titleOk}`, verdict(titleOk, !x.rb), SRC.pg),
      I("NO_CDC_FOR_ROLLBACK", "No change record for the rolled-back update", "exactly one revision-2 record (the control)", `${rev2.length} revision-2 record(s) for this event key`, verdict(rev2.length === 1, !x.cdcRecs), SRC.kafka),
      I("PIPELINE_ALIVE", "The pipeline was alive during the window", "the control commit advanced the Redis fence to 2 within the window", `control committed revision ${x.control?.revision}; fence ${x.controlConv?.fenceAt ? "advanced" : "not advanced"} (${x.controlConv?.observedMs ?? "n/a"} ms); window ${Math.round((x.windowMs ?? 0) / 1000)} s`, x.controlConv?.converged ? "PASS" : "INCONCLUSIVE", SRC.state),
    ];
  },
};

// ------------------------------------------------------------------------------------------------ E03
export const E03 = {
  ...common, id: "E03", key: "atomic-outbox-delivery", title: "Atomic outbox delivery", dashboard: "outbox", needs: ["kafka", "connect", "notif"], streaming: ["outbox-cdc", "notif-consumer"],
  pipelines: ["domain-outbox"], highlight: ["redis", "postgres", "wal", "debezium", "kafka", "consumer", "inbox"],
  summary: "N valid registrations go through the real API. Every confirmed registration must have exactly one committed outbox row, one logical event on Kafka, one inbox row and one notification intent downstream, and the sets of event ids must be equal at every hop.",
  architecture: "The registration transaction writes the confirmation AND a registration_domain_outbox row atomically. Debezium reads the committed outbox rows from the WAL and its Outbox Event Router publishes each to events.Registration (key = registration id, headers carry the logical event id). notification-service consumes them; an inbox row (primary key (consumer, event_id)) in the same transaction as the effects makes delivery effectively-once even though the pipeline is at-least-once. The experiment counts every stage independently (HTTP, Redis, PostgreSQL, outbox, physical Kafka records, unique logical ids, inbox, intents) and compares the id SETS, not only the counts.",
  concepts: ["transactional outbox", "Outbox Event Router", "at-least-once delivery", "inbox idempotency", "id-set equality"],
  params: [num("registrations", "Registrations", 20, 1, 200, { unit: "users", presets: [10, 20, 50, 200] }), num("paceMs", "Pause between joins", 60, 0, 500, { unit: "ms", step: 10 })],
  presetSets: [{ label: "20 registrations", params: { registrations: 20, paceMs: 60 } }, { label: "200", params: { registrations: 200, paceMs: 20 } }],
  invariants: meta([
    ["ALL_CONFIRMED", "Every accepted registration is confirmed", "N confirmed in PostgreSQL"],
    ["NO_OVERSELL", "Capacity never exceeded", "confirmed <= capacity and no duplicate active registration"],
    ["OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per confirmation", "N RegistrationConfirmed rows for this group event"],
    ["KAFKA_UNIQUE_EVENTS", "N unique logical events on Kafka", "unique logical ids = N (physical count reported separately)"],
    ["INBOX_AND_EFFECTS", "N inbox rows and N notification intents", "inbox = intents = N for this group event"],
    ["ID_SET_EQUALITY", "The id sets are equal across outbox, Kafka and inbox", "outbox ids = Kafka ids = inbox ids"],
  ]),
  sourceFiles: [FILES.recorder, FILES.v5, FILES.outboxConnector, FILES.notifListener],
  tests: [TESTS.events, TESTS.notif],
  limitations: [...EVENT_LIMITATIONS, "outbox created_at is the database now() of the registration transaction (transaction start), so end-to-end intervals measured from it include the transaction's own duration (milliseconds).", "Kafka records are read from the offsets noted before the first join and filtered by the group event id in the payload, so other traffic on the topic is ignored."],
  async prepare(ctx) { const n = ctx.params.registrations; await ctx.provisionUsers(n); ctx.ev1 = await ctx.edEvent("E03 outbox", n + 10, { waitFence: false }); ctx.ed.e03 = {}; },
  async warmup(ctx) { await ctx.fetchParticipants(ctx.params.registrations); await ctx.client.warm(4); ctx.ed.e03.regStart = await ctx.ed.kafka.endOffsets(REG_TOPIC); },
  async run(ctx) {
    const x = ctx.ed.e03, ev = ctx.ev1, N = ctx.params.registrations;
    let i = 0;
    for (const p of ctx.participants) { if (ctx.stopped) break; await ctx.join(p, ev, { track: false }); ctx.progress("RUNNING", ++i, N, "Joining"); if (ctx.params.paceMs) await ctx.sleep(ctx.params.paceMs); }
    await ctx.resolveUncertain();
    x.accepted = ctx.acceptedSet(ev).size;
    const dl = Date.now() + 120_000;
    const waitFor = async (label, fn) => { const r = await until(fn, { timeoutMs: Math.max(1000, dl - Date.now()), everyMs: 1000, signal: ctx.signal }); if (!r) ctx.gap(`timed out waiting for ${label}`); return r; };
    ctx.progress("RUNNING", N, N, "Waiting for confirmations");
    await waitFor(`${N} confirmed registrations`, async () => (await ctx.ed.pgx.registrationCounts(ev.id)).confirmed >= x.accepted);
    ctx.progress("RUNNING", N, N, "Waiting for the outbox, Kafka and the inbox");
    await waitFor("outbox rows", async () => (await ctx.ed.pgx.outboxByGroupEvent(ev.id)).length >= x.accepted);
    await waitFor("inbox rows", async () => (await ctx.ed.pgx.inboxByGroupEvent(ev.id)).length >= x.accepted);
    await sleep(1500, ctx.signal);
    x.regs = await ctx.ed.pgx.registrationCounts(ev.id);
    x.event = await ctx.ed.pgx.groupEvent(ev.id);
    x.outbox = await ctx.ed.pgx.outboxByGroupEvent(ev.id);
    x.inbox = await ctx.ed.pgx.inboxByGroupEvent(ev.id);
    x.intents = await ctx.ed.pgx.intentsByGroupEvent(ev.id);
    x.projection = await ctx.ed.pgx.projectionByGroupEvent(ev.id);
    x.redis = (await ctx.deps.redis.events([ev.id]))[ev.id];
    x.regEnd = await ctx.ed.kafka.endOffsets(REG_TOPIC);
    x.kafka = (await ctx.ed.kafka.readRange(REG_TOPIC, x.regStart, x.regEnd)).filter((r) => r.json?.payload?.groupEventId === ev.id);
  },
  async invariantsFor(ctx) {
    const x = ctx.ed.e03, ev = ctx.ev1, N = ctx.params.registrations, rec = ctx.ed.rec;
    const confirmedOutbox = (x.outbox ?? []).filter((o) => o.type === "RegistrationConfirmed");
    const kafkaIds = (x.kafka ?? []).map((r) => r.headers.eventId ?? r.json?.eventId);
    const uniqueKafka = new Set(kafkaIds);
    const outboxIds = new Set((x.outbox ?? []).map((o) => o.id)), inboxIds = new Set((x.inbox ?? []).map((i) => i.eventId));
    const sameSet = (a, b) => a.size === b.size && [...a].every((v) => b.has(v));
    const eq = sameSet(outboxIds, uniqueKafka) && sameSet(uniqueKafka, inboxIds);
    const missing = [...outboxIds].filter((v) => !uniqueKafka.has(v) || !inboxIds.has(v)).length;
    Object.assign(rec.kpis, { httpAccepted: x.accepted ?? null, redisAdmitted: x.redis?.admitted ?? null, confirmedRegistrations: x.regs?.confirmed ?? null, expectedLogicalEvents: N, committedOutboxRows: confirmedOutbox.length, physicalKafkaRecords: kafkaIds.length, uniqueLogicalEvents: uniqueKafka.size, inboxRows: x.inbox?.length ?? null, businessEffects: x.intents?.rows ?? null, duplicateDeliveries: kafkaIds.length - uniqueKafka.size, missingEvents: missing });
    const byId = new Map((x.kafka ?? []).map((r) => [r.headers.eventId ?? r.json?.eventId, r]));
    const inboxBy = new Map((x.inbox ?? []).map((i) => [i.eventId, i]));
    const c2k = [], k2c = [], c2e = [], e2e = [];
    for (const o of x.outbox ?? []) {
      const k = byId.get(o.id), ib = inboxBy.get(o.id);
      if (k?.timestamp && o.createdAtMs) c2k.push(k.timestamp - o.createdAtMs);
      if (k?.timestamp && ib?.receivedAtMs) k2c.push(ib.receivedAtMs - k.timestamp);
      if (ib?.receivedAtMs && ib?.processedAtMs) c2e.push(ib.processedAtMs - ib.receivedAtMs);
      if (o.createdAtMs && ib?.processedAtMs) e2e.push(ib.processedAtMs - o.createdAtMs);
    }
    rec.latencyMs.cdcToKafka = lat(c2k); rec.latencyMs.kafkaToConsumer = lat(k2c); rec.latencyMs.consumerToEffect = lat(c2e); rec.latencyMs.endToEnd = lat(e2e);
    rec.latencyMs.semantics = "cdcToKafka = Kafka record timestamp - outbox created_at (database now() of the registration transaction): it spans WAL capture, the Outbox Event Router and the producer, which are not separately observable for the outbox connector; kafkaToConsumer = inbox received_at - Kafka record timestamp (database clock vs Kafka producer time, same Docker VM clock); consumerToEffect = inbox processed_at - received_at; endToEnd = inbox processed_at - outbox created_at. All timestamps are container-side (one VM clock); no lab-host clock is involved.";
    for (const o of (x.outbox ?? []).slice(0, 3)) {
      const k = byId.get(o.id), ib = inboxBy.get(o.id);
      rec.trace.push({ label: `registration ${o.aggregateId.slice(0, 8)}`, eventId: o.id, notes: "first outbox rows of the run", stages: [
        stage("business_tx_commit", o.createdAtMs, "outbox created_at (now() of the registration transaction)"), stage("outbox_row", o.createdAtMs, "registration_domain_outbox.created_at"),
        stage("kafka_record", k?.timestamp ?? null, "Kafka record timestamp"), stage("inbox_tx", ib?.receivedAtMs ?? null, "inbox_events.received_at"), stage("effect_committed", ib?.processedAtMs ?? null, "inbox_events.processed_at")] });
    }
    eov(ctx, "CONFIRMED", `${N}`, `${x.regs?.confirmed}`); eov(ctx, "OUTBOX_ROWS", `${N}`, `${confirmedOutbox.length}`);
    eov(ctx, "KAFKA_UNIQUE_LOGICAL", `${N}`, `${uniqueKafka.size} (physical ${kafkaIds.length})`); eov(ctx, "INBOX", `${N}`, `${x.inbox?.length}`); eov(ctx, "INTENTS", `${N}`, `${x.intents?.rows}`);
    ctx.ed.summary = `${x.regs?.confirmed}/${N} confirmed; outbox ${confirmedOutbox.length}; Kafka unique ${uniqueKafka.size} (physical ${kafkaIds.length}); inbox ${x.inbox?.length}; intents ${x.intents?.rows}; id sets ${eq ? "equal" : "DIFFER"}`;
    const unknown = !x.regs || !x.inbox || !x.kafka;
    return [
      I("ALL_CONFIRMED", "Every accepted registration is confirmed", `${N} confirmed`, `accepted ${x.accepted}, confirmed ${x.regs?.confirmed}`, verdict(x.regs?.confirmed === N && x.accepted === N, unknown), SRC.pg),
      I("NO_OVERSELL", "Capacity never exceeded", `confirmed <= ${ev.capacity}, 0 duplicate active`, `confirmed ${x.regs?.confirmed}, seats_taken ${x.event?.seatsTaken}, duplicate active ${x.regs?.duplicateActive}`, verdict((x.regs?.confirmed ?? 0) <= ev.capacity && x.regs?.duplicateActive === 0 && x.event?.seatsTaken === x.regs?.confirmed, unknown), SRC.pg),
      I("OUTBOX_EVENT_FOR_EVERY_COMMIT", "One committed outbox row per confirmation", `${N} RegistrationConfirmed rows`, `${confirmedOutbox.length} confirmed rows (${(x.outbox ?? []).length} rows in total), ${new Set(confirmedOutbox.map((o) => o.aggregateId)).size} distinct registrations`, verdict(confirmedOutbox.length === N && new Set(confirmedOutbox.map((o) => o.aggregateId)).size === N, unknown), SRC.pg),
      I("KAFKA_UNIQUE_EVENTS", "N unique logical events on Kafka", `${N} unique logical event ids`, `${uniqueKafka.size} unique ids in ${kafkaIds.length} physical record(s) (${kafkaIds.length - uniqueKafka.size} duplicate deliveries)`, verdict(uniqueKafka.size === N, !x.kafka), SRC.kafka),
      I("INBOX_AND_EFFECTS", "N inbox rows and N notification intents", `inbox ${N}, intents ${N}, projection ${N}`, `inbox ${x.inbox?.length}, intents ${x.intents?.rows} (${x.intents?.distinct} distinct), projection ${x.projection?.length}`, verdict(x.inbox?.length === N && x.intents?.rows === N && x.intents?.distinct === N && x.projection?.length === N, unknown), SRC.notifdb),
      I("ID_SET_EQUALITY", "The id sets are equal across outbox, Kafka and inbox", "outbox ids = Kafka ids = inbox ids", `outbox ${outboxIds.size}, Kafka ${uniqueKafka.size}, inbox ${inboxIds.size}; ${missing} id(s) missing from a later hop`, verdict(eq, unknown), `${SRC.pg}; ${SRC.kafka}; ${SRC.notifdb}`),
    ];
  },
};
