import { num } from "../lib/params.js";
import { inv, SRC, factsOf, takeSnapshot } from "../lib/verifier.js";
import { delta } from "../lib/metrics.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, Blocked } from "./common.js";

export default {
  id: "S06",
  key: "inventory-compensation",
  title: "Inventory compensation",
  summary: "Users are admitted (seats reserved in Redis) while the consumer is paused; then the event is cancelled by an administrator. When the consumer resumes, fulfilment fails permanently for every admission (event cancelled) and the Lua release-and-ack script returns each seat exactly once.",
  concepts: ["permanent fulfilment failure", "compensation (SREM + INCR) atomically with XACK", "FAILED / CANCELLED status and reason", "idempotent participant cancel"],
  params: [
    num("users", "Admitted users", 10, 1, 100, { unit: "users" }),
    num("capacity", "Seats", 20, 1, 200, { unit: "seats" }),
    num("holdSec", "Pause before cancel", 3, 1, 60, { unit: "s" }),
  ],
  presetSets: [{ label: "10 admitted / 20 seats", params: { users: 10, capacity: 20, holdSec: 3 } }],
  invariants: [
    { id: "PAUSE_EFFECT_OBSERVED", name: "Seats were reserved but not yet persisted", expected: "Redis remaining = capacity - users, nothing in PostgreSQL" },
    { id: "LATE_JOIN_REFUSED", name: "Joins after the cancel are refused at admission", expected: "409 CANCELLED" },
    { id: "ALL_FAILED_WITH_REASON", name: "Every admission failed with reason CANCELLED", expected: "FAILED rows with failure_reason CANCELLED = users; status API FAILED / CANCELLED" },
    { id: "COMPENSATION_RELEASED", name: "Inventory released exactly once", expected: "Redis remaining = capacity, admitted set empty, seats_taken = 0" },
    { id: "IDEMPOTENT_DELETE", name: "Participant DELETE after failure is idempotent", expected: "204 and no inventory change" },
  ],
  sourceFiles: [SOURCE_FILES.consumer, SOURCE_FILES.fulfilment, SOURCE_FILES.releaseAck, SOURCE_FILES.admin, SOURCE_FILES.seatStore],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "Failure path used: event CANCELLED between admission and fulfilment. fulfil() runs tryReserveSeat, which fails on a cancelled event; the consumer then throws EventRegistrationException(CANCELLED) -> fail() -> recordFailure (FAILED/CANCELLED row) -> releaseAndAcknowledge (Lua release-and-ack: XACK first, then SREM + INCR only once). This is the real, permanent-failure path that releases inventory.",
    "Every permanent failure correlates with an event that cannot take new admissions (cancelled, closed, not open), so reusing the released capacity on the same event is not possible by design; reuse of a released seat is exercised by S08 (cancel then rebook).",
    "The overlay's compensation counter (groupevent_compensation_total{result=\"applied\"}) is application-wide; its delta over the run is reported when the metrics endpoint is reachable.",
  ],

  async prepare(ctx) {
    const s = await ctx.deps.faults.status();
    if (!s.available) throw new Blocked(`consumer fault switch unavailable: ${s.reason}`);
    if (s.mode !== "NONE") await ctx.deps.faults.restore(ctx.log);
    ctx.onCleanup(() => ctx.deps.faults.restore(ctx.log));
    await ctx.provisionUsers(ctx.params.users + 1);
    await ctx.newEvent({ label: "S06 compensation", capacity: ctx.params.capacity });
  },
  async warmup(ctx) { await ctx.fetchParticipants(ctx.params.users + 1); await ctx.client.warm(4); },

  async run(ctx) {
    const [ev] = ctx.events;
    const { faults, redis } = ctx.deps;
    const users = ctx.participants.slice(0, ctx.params.users);
    const late = ctx.participants[ctx.params.users];
    const x = ctx.extra.s06 = {};
    ctx.mark("pausing the consumer (PAUSED_BEFORE_READ)");
    const set = await faults.setMode("PAUSED_BEFORE_READ");
    if (set.mode !== "PAUSED_BEFORE_READ") throw new Error(`fault mode was not applied (status says ${set.mode})`);
    for (const p of users) { if (ctx.stopped) break; await ctx.join(p, ev, { track: false }); }
    ctx.mark(`${ctx.acceptedSet(ev).size} users admitted; seats reserved in Redis, nothing persisted yet`);
    await ctx.sleep(ctx.params.holdSec * 1000);
    x.paused = await takeSnapshot(ctx.deps, ctx.events);
    const m0 = ctx.deps.metrics.digest(await ctx.deps.metrics.scrape(ctx.cfg));

    ctx.mark("administrator cancels the event (admission meta becomes CANCELLED; existing admissions untouched)");
    const cs = await ctx.cancelEvent(ev);
    x.cancelStatus = cs;
    if (cs !== 204) throw new Error(`admin cancel returned HTTP ${cs}`);
    if (late) { const r = await ctx.join(late, ev, { track: false }); x.lateJoin = { status: r.res.status, code: r.res.code }; ctx.mark(`late join answered ${r.res.status} ${r.res.code ?? ""}`); }
    x.afterCancel = await takeSnapshot(ctx.deps, ctx.events);

    ctx.mark("restoring the consumer (mode NONE)");
    x.restored = await faults.restore(ctx.log);
    const t0 = Date.now();
    // Wait for the compensation to finish (bounded): all admissions failed and the admitted set is empty.
    let done = false;
    while (Date.now() - t0 < 90_000 && !ctx.stopped) {
      const snap = await takeSnapshot(ctx.deps, ctx.events);
      const f = factsOf(snap, ev), st = snap.redis.stream;
      if (f.failed === ctx.acceptedSet(ev).size && f.admitted === 0 && st?.streamPending === 0) { done = true; break; }
      await ctx.sleep(500);
    }
    x.compensationMs = done ? Date.now() - t0 : null;
    ctx.mark(done ? `all admissions failed and compensated ${(x.compensationMs / 1000).toFixed(1)} s after restore` : "compensation did not finish within the time limit");
    const m1 = ctx.deps.metrics.digest(await ctx.deps.metrics.scrape(ctx.cfg));
    x.compensationsApplied = delta(m0?.compensationApplied ?? null, m1?.compensationApplied ?? null);
    ctx.compensations = x.compensationsApplied;

    // Status API for a sample, then idempotent participant DELETE.
    x.statuses = [];
    for (const p of users.slice(0, Math.min(5, users.length))) { const r = await ctx.status(p, ev); x.statuses.push(`${r.json?.status ?? "HTTP " + r.status}${r.json?.reason ? "/" + r.json.reason : ""}`); }
    const before = factsOf(await takeSnapshot(ctx.deps, ctx.events), ev);
    x.deletes = [];
    for (const p of users.slice(0, Math.min(3, users.length))) { const r = await ctx.cancelRegistration(p, ev); x.deletes.push(r.status); }
    await ctx.sleep(500);
    const after = factsOf(await takeSnapshot(ctx.deps, ctx.events), ev);
    x.deleteUnchanged = before.seatsRedis !== null && before.seatsRedis === after.seatsRedis && before.seatsTaken === after.seatsTaken && before.admitted === after.admitted;
    x.beforeDelete = { seatsRedis: before.seatsRedis, seatsTaken: before.seatsTaken };
    x.afterDelete = { seatsRedis: after.seatsRedis, seatsTaken: after.seatsTaken };
  },

  invariantsFor(ctx, { post, quiet }) {
    const [ev] = ctx.events;
    const x = ctx.extra.s06;
    const t = at();
    if (!x?.paused) return [inv("PAUSE_EFFECT_OBSERVED", "Seats were reserved but not yet persisted", "evidence taken while paused", "no evidence (run stopped early)", "INCONCLUSIVE", SRC.redis, t)];
    const n = ctx.acceptedSet(ev).size;
    const fp = factsOf(x.paused, ev);
    const f = factsOf(post, ev);
    const q = quiet?.quiescent === true;
    const pick = (ok, unknown) => (unknown ? "INCONCLUSIVE" : ok ? "PASS" : "FAIL");
    return [
      inv("PAUSE_EFFECT_OBSERVED", "Seats were reserved but not yet persisted", `Redis remaining = ${ev.capacity} - ${n}, admitted = ${n}, no PostgreSQL rows`,
        `redis remaining=${fp.seatsRedis}, admitted=${fp.admitted}, persisted rows=${fp.rows}`, pick(fp.seatsRedis === ev.capacity - n && fp.admitted === n && fp.rows === 0, fp.seatsRedis === null || fp.rows === null), `${SRC.redis} + ${SRC.pg}`, t),
      inv("LATE_JOIN_REFUSED", "Joins after the cancel are refused at admission", "409 CANCELLED, no state change", x.lateJoin ? `HTTP ${x.lateJoin.status} ${x.lateJoin.code ?? ""}` : "no late join was made", pick(x.lateJoin?.status === 409 && x.lateJoin?.code === "CANCELLED", !x.lateJoin), SRC.http, t),
      inv("ALL_FAILED_WITH_REASON", "Every admission failed with reason CANCELLED", `${n} FAILED rows with failure_reason CANCELLED; status API FAILED/CANCELLED`,
        `failed rows=${f.failed}, reasons=${JSON.stringify(f.failedReasons ?? {})}, status API sample ${JSON.stringify(x.statuses ?? [])}`,
        pick(f.failed === n && (f.failedReasons?.CANCELLED ?? 0) === n && (x.statuses ?? []).every((s) => s === "FAILED/CANCELLED"), f.failed === null || !q), `${SRC.pg} + ${SRC.status}`, t),
      inv("COMPENSATION_RELEASED", "Inventory released exactly once", `Redis remaining = ${ev.capacity}, admitted = 0, seats_taken = 0${x.compensationsApplied === null || x.compensationsApplied === undefined ? "" : `, compensation applied = ${n}`}`,
        `redis remaining=${f.seatsRedis}, admitted=${f.admitted}, seats_taken=${f.seatsTaken}, compensations applied (app-wide delta)=${x.compensationsApplied ?? "N/A"}`,
        pick(f.seatsRedis === ev.capacity && f.admitted === 0 && f.seatsTaken === 0 && (x.compensationsApplied == null || x.compensationsApplied === n), f.seatsRedis === null || !q), `${SRC.redis} + ${SRC.pg}`, t),
      inv("IDEMPOTENT_DELETE", "Participant DELETE after failure is idempotent", "204 and no inventory change",
        `DELETE answers ${JSON.stringify(x.deletes ?? [])}; seats ${JSON.stringify(x.beforeDelete)} -> ${JSON.stringify(x.afterDelete)}`, pick((x.deletes ?? []).length > 0 && x.deletes.every((s) => s === 204) && x.deleteUnchanged, !(x.deletes ?? []).length), `${SRC.http} + ${SRC.redis}`, t),
    ];
  },
  quiesceTimeoutMs: 60_000,
};
