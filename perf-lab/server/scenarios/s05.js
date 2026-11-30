import { num } from "../lib/params.js";
import { inv, SRC, factsOf, takeSnapshot, waitQuiescent, acceptedAccounted } from "../lib/verifier.js";
import { delta } from "../lib/metrics.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, Blocked } from "./common.js";

const MODE = { A: "PAUSED_BEFORE_READ", B: "STOP_AFTER_READ" };
const TYPE = { A: "A_CONSUMER_PAUSED_BEFORE_READ", B: "B_CONSUMER_STOPPED_AFTER_READ_BEFORE_ACK" };

export default {
  id: "S05",
  key: "consumer-recovery",
  title: "Consumer recovery",
  summary: "The stream consumer is made unavailable while users register, then restored. Case A: it never reads (admissions pile up as unread lag). Case B: it reads but never acknowledges (a crash between read and ack; entries become pending). After recovery every accepted request must reach a terminal state with no loss and no duplicate effect.",
  concepts: ["Redis Streams consumer group", "XREADGROUP / XPENDING / XCLAIM", "at-least-once delivery", "idempotent fulfilment"],
  params: [
    { name: "case", label: "Failure case", type: "select", options: ["A", "B"], default: "A", optionLabels: { A: "A: consumer paused before read", B: "B: consumer stopped after read, before ack" } },
    num("users", "Users", 30, 2, 200, { unit: "users" }),
    num("capacity", "Seats", 100, 1, 1000, { unit: "seats" }),
    num("holdSec", "Fault duration", 8, 3, 60, { unit: "s" }),
  ],
  presetSets: [
    { label: "Case A: paused before read", params: { case: "A", users: 30, capacity: 100, holdSec: 8 } },
    { label: "Case B: stopped after read", params: { case: "B", users: 30, capacity: 100, holdSec: 8 } },
  ],
  invariants: [
    { id: "FAULT_EFFECT_OBSERVED", name: "The injected fault had its expected effect", expected: "A: unread lag = accepted, nothing persisted; B: entries pending, nothing persisted" },
    { id: "ACCEPTED_NOT_LOST", name: "No accepted request lost", expected: "every accepted participant has a registration row" },
    { id: "ALL_RECOVERED", name: "All accepted reach a terminal state after recovery", expected: "confirmed = accepted, stream pending = 0, lag = 0" },
    { id: "NO_OVERSELLING", name: "No overselling", expected: "confirmed <= capacity" },
    { id: "NO_DUPLICATE_ACTIVE", name: "No duplicate effects", expected: "no duplicate active rows; seats_taken = confirmed = accepted" },
    { id: "FAULT_RESTORED", name: "Fault mode restored", expected: "consumer mode NONE verified" },
  ],
  sourceFiles: [SOURCE_FILES.consumer, SOURCE_FILES.fulfilment, "Project/Backend/activity-service/src/main/java/com/jay/outdoor/activity/perflab"],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "The fault switch is a test-only, property-gated, key-protected endpoint inside activity-service (not part of the product); it only changes whether the poll reads / processes / acknowledges. Admission is unaffected.",
    "The overlay shortens the pending-entry min-idle to 5 s (application default 30 s) so a recovery demonstration stays short; recovery time here scales with that setting.",
    "Reclaimed count is the delta of the application-wide counter groupevent_fulfillment_reclaimed_total over the run.",
    "A single activity-service instance consumes the stream; multi-instance claiming is not exercised.",
  ],

  async prepare(ctx) {
    const s = await ctx.deps.faults.status();
    if (!s.available) throw new Blocked(`consumer fault switch unavailable: ${s.reason}`);
    if (s.mode !== "NONE") await ctx.deps.faults.restore(ctx.log);
    ctx.onCleanup(() => ctx.deps.faults.restore(ctx.log));
    await ctx.provisionUsers(ctx.params.users);
    await ctx.newEvent({ label: `S05 case ${ctx.params.case}`, capacity: ctx.params.capacity });
  },
  async warmup(ctx) { await ctx.fetchParticipants(ctx.params.users); await ctx.client.warm(4); },

  async run(ctx) {
    const c = ctx.params.case, mode = MODE[c];
    const [ev] = ctx.events;
    const { redis, pg, faults } = ctx.deps;
    const rec = { type: TYPE[c], acceptedBefore: null, unreadLag: null, pendingEntries: null, reclaimed: null, recoveryMs: null, timeline: ctx.timeline };
    ctx.recovery = rec;
    ctx.mark(`setting consumer mode ${mode}`);
    const set = await faults.setMode(mode);
    if (set.mode !== mode) throw new Error(`fault mode was not applied (status says ${set.mode})`);
    ctx.faultMarkedAt = Date.now();
    ctx.mark(`consumer mode ${mode} verified; ${ctx.participants.length} users join`);
    for (const p of ctx.participants) { if (ctx.stopped) break; await ctx.join(p, ev, { track: false }); }
    rec.acceptedBefore = ctx.acceptedSet(ev).size;
    ctx.mark(`${rec.acceptedBefore} registrations accepted (202 QUEUED) while the consumer is down`);
    // Hold the fault so the effect is visible, then take evidence.
    await ctx.sleep(ctx.params.holdSec * 1000);
    const during = await takeSnapshot(ctx.deps, ctx.events);
    const f = factsOf(during, ev);
    rec.unreadLag = during.redis.stream?.streamLag ?? null;
    rec.pendingEntries = during.redis.stream?.streamPending ?? null;
    const sample = ctx.participants.slice(0, Math.min(5, ctx.participants.length));
    const states = [];
    for (const p of sample) { const r = await ctx.status(p, ev); states.push(r.json?.status ?? `HTTP ${r.status}`); }
    ctx.extra.during = { stream: during.redis.stream, confirmed: f.confirmed, rows: f.rows, admitted: f.admitted, statusApiSample: states };
    ctx.mark(`during fault: lag=${rec.unreadLag}, pending=${rec.pendingEntries}, persisted rows=${f.rows}, status API sample ${JSON.stringify(states)}`);
    ctx.metricsBefore = ctx.deps.metrics.digest(await ctx.deps.metrics.scrape(ctx.cfg));

    // Restore and time the recovery.
    const tRestore = Date.now();
    ctx.mark("restoring consumer mode NONE");
    const restored = await faults.restore(ctx.log);
    ctx.extra.faultRestored = restored;
    ctx.mark(restored ? "consumer mode NONE verified" : "consumer mode NONE could NOT be verified");
    const deadline = Date.now() + 120_000;
    let firstConfirmed = null;
    while (Date.now() < deadline && !ctx.stopped) {
      const snap = await takeSnapshot(ctx.deps, ctx.events);
      const x = factsOf(snap, ev);
      if (x.confirmed !== null && x.confirmed > 0 && firstConfirmed === null) { firstConfirmed = Date.now(); ctx.mark(`first registration confirmed ${((firstConfirmed - tRestore) / 1000).toFixed(1)} s after restore`); }
      const st = snap.redis.stream;
      if (x.confirmed === rec.acceptedBefore && st?.streamPending === 0 && (st.streamLag === 0 || st.streamLag === null)) { rec.recoveryMs = Date.now() - tRestore; break; }
      await ctx.sleep(500);
    }
    ctx.mark(rec.recoveryMs === null ? "recovery did not complete within the time limit" : `all accepted registrations confirmed ${(rec.recoveryMs / 1000).toFixed(1)} s after restore`);
    const after = ctx.deps.metrics.digest(await ctx.deps.metrics.scrape(ctx.cfg));
    rec.reclaimed = delta(ctx.metricsBefore?.reclaimed ?? null, after?.reclaimed ?? null);
    if (rec.reclaimed === null) ctx.gap("groupevent_fulfillment_reclaimed_total not available from the metrics endpoint (reclaimed count is N/A)");
  },

  invariantsFor(ctx, { post, quiet }) {
    const [ev] = ctx.events;
    const rec = ctx.recovery ?? {};
    const d = ctx.extra.during;
    const f = factsOf(post, ev);
    const t = at();
    const caseA = ctx.params.case === "A";
    let effect;
    if (!d) effect = inv("FAULT_EFFECT_OBSERVED", "The injected fault had its expected effect", "evidence taken during the fault", "no evidence (run stopped early)", "INCONCLUSIVE", SRC.redis, t);
    else {
      const persistedNone = d.rows === 0;
      const statusQueued = d.statusApiSample.every((s) => s === "QUEUED");
      const ok = caseA ? (d.stream?.streamLag === rec.acceptedBefore && persistedNone && statusQueued) : ((d.stream?.streamPending ?? 0) > 0 && persistedNone && statusQueued);
      const unknown = d.stream === null || d.stream?.streamLag === undefined;
      effect = inv("FAULT_EFFECT_OBSERVED", "The injected fault had its expected effect",
        caseA ? `unread lag = accepted (${rec.acceptedBefore}), no registration persisted, status API QUEUED` : "entries pending (read, not acknowledged), no registration persisted, status API QUEUED",
        `lag=${d.stream?.streamLag ?? "N/A"}, pending=${d.stream?.streamPending ?? "N/A"}, persisted rows=${d.rows}, status API sample ${JSON.stringify(d.statusApiSample)}`,
        unknown ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL", `${SRC.redis} + ${SRC.pg} + ${SRC.status}`, t);
    }
    const recovered = f.confirmed === rec.acceptedBefore && rec.recoveryMs !== null;
    return [
      effect,
      acceptedAccounted({ events: ctx.events, post, acceptedByEvent: { [ev.id]: ctx.acceptedSet(ev).size }, quiet }),
      inv("ALL_RECOVERED", "All accepted reach a terminal state after recovery", `confirmed = accepted (${rec.acceptedBefore}), pending = 0, lag = 0`,
        `confirmed=${f.confirmed}, recovery ${rec.recoveryMs === null ? "did not complete" : (rec.recoveryMs / 1000).toFixed(1) + " s"}`, f.confirmed === null ? "INCONCLUSIVE" : recovered ? "PASS" : "FAIL", SRC.pg, t),
      inv("EXACTLY_ONCE_EFFECT", "No duplicate effects of redelivery", "seats_taken = confirmed = accepted; one row per participant",
        `seats_taken=${f.seatsTaken}, confirmed=${f.confirmed}, rows=${f.rows}, accepted=${rec.acceptedBefore}`, f.rows === null || quiet?.quiescent !== true ? "INCONCLUSIVE" : (f.seatsTaken === f.confirmed && f.confirmed === rec.acceptedBefore && f.rows === rec.acceptedBefore ? "PASS" : "FAIL"), SRC.pg, t),
      inv("FAULT_RESTORED", "Fault mode restored", "consumer mode NONE verified through the status endpoint", ctx.extra.faultRestored ? "NONE verified" : "not verified", ctx.extra.faultRestored ? "PASS" : "FAIL", "Fault status endpoint", t),
    ];
  },
  finalize(ctx) {
    if (ctx.recovery) ctx.recovery.timeline = ctx.timeline;
  },
  quiesceTimeoutMs: 60_000,
};
