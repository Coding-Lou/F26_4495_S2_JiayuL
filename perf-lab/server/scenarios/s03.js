import { num } from "../lib/params.js";
import { inv, SRC, factsOf } from "../lib/verifier.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, joinSummary, noUnexpectedErrors } from "./common.js";

export default {
  id: "S03",
  key: "duplicate-registration",
  title: "Duplicate registration",
  summary: "One user fires many concurrent joins. Exactly one registration and exactly one seat may result; every repeated request must get a valid idempotent answer (202 QUEUED, then 200 with the current state).",
  concepts: ["idempotent admission (SISMEMBER first)", "partial unique index", "duplicate requests vs duplicate records"],
  params: [
    num("requests", "Concurrent joins", 100, 2, 500, { unit: "requests", presets: [20, 100, 500] }),
    num("capacity", "Seats", 10, 1, 100, { unit: "seats" }),
  ],
  presetSets: [{ label: "100 concurrent joins / 10 seats", params: { requests: 100, capacity: 10 } }, { label: "smoke 20 requests", params: { requests: 20, capacity: 10 } }],
  invariants: [
    { id: "EXACTLY_ONE_ACTIVE", name: "Exactly one active registration", expected: "1" },
    { id: "EXACTLY_ONE_SEAT", name: "Exactly one net seat consumed", expected: "seats_taken = 1 and Redis remaining = capacity - 1" },
    { id: "NO_DUPLICATE_ROWS", name: "No duplicate database rows", expected: "1 row for the participant and event" },
    { id: "IDEMPOTENT_OUTCOMES", name: "Repeated joins gave valid idempotent outcomes", expected: "only 202 (QUEUED) or 200; after confirmation 200 CONFIRMED" },
  ],
  sourceFiles: [SOURCE_FILES.admission, SOURCE_FILES.registration, SOURCE_FILES.migration],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [...COMMON_LIMITATIONS, "All requests come from one account; they exercise the Redis SISMEMBER guard and the PostgreSQL partial unique index, not the multi-user path."],
  prepare: async (ctx) => {
    await ctx.provisionUsers(1);
    await ctx.newEvent({ label: "S03 duplicate registration", capacity: ctx.params.capacity });
  },
  async warmup(ctx) { await ctx.fetchParticipants(1); },
  async run(ctx) {
    const [ev] = ctx.events; const [p] = ctx.participants;
    ctx.mark(`releasing ${ctx.params.requests} concurrent joins from one user`);
    await ctx.joinBurst(Array.from({ length: ctx.params.requests }, () => ({ p, ev })));
    ctx.extra.s03 = { burst: joinSummary(ctx).by };
    // Wait for the registration to be confirmed, then repeat the join: it must now answer 200 CONFIRMED.
    const deadline = Date.now() + 30_000;
    let state = null;
    while (Date.now() < deadline && !ctx.stopped) {
      const r = await ctx.status(p, ev);
      state = r.json?.status ?? null;
      if (state === "CONFIRMED") break;
      await ctx.sleep(200);
    }
    ctx.mark(`participant state before repeat joins: ${state}`);
    const repeats = [];
    for (let i = 0; i < 5 && !ctx.stopped; i++) { const { res } = await ctx.join(p, ev, { track: false }); repeats.push({ status: res.status, state: res.json?.status ?? null }); }
    ctx.extra.s03.repeats = repeats;
    await ctx.finishTracking();
  },
  invariantsFor(ctx, { post, quiet }) {
    const ev = ctx.events[0];
    const f = factsOf(post, ev);
    const rep = ctx.extra.s03?.repeats ?? [];
    const burstOk = ctx.joins.slice(0, ctx.params.requests).every((j) => j.status === 202 || j.status === 200);
    const repeatOk = rep.length > 0 && rep.every((r) => r.status === 200 && r.state === "CONFIRMED");
    const s = joinSummary(ctx);
    const q = quiet?.quiescent === true;
    const pick = (cond, unknown) => (unknown ? "INCONCLUSIVE" : cond ? "PASS" : "FAIL");
    return [
      inv("EXACTLY_ONE_ACTIVE", "Exactly one active registration", "1 active row", f.activeRows === null ? "unreadable" : `active rows=${f.activeRows}, confirmed=${f.confirmed}`, pick(f.activeRows === 1, f.activeRows === null || !q), SRC.pg, at()),
      inv("EXACTLY_ONE_SEAT", "Exactly one net seat consumed", `seats_taken = 1 and Redis remaining = ${ev.capacity - 1}`,
        f.seatsTaken === null || f.seatsRedis === null ? "unreadable" : `seats_taken=${f.seatsTaken}, redis remaining=${f.seatsRedis}, admitted=${f.admitted}`,
        pick(f.seatsTaken === 1 && f.seatsRedis === ev.capacity - 1, f.seatsTaken === null || f.seatsRedis === null || !q), SRC.pg, at()),
      inv("NO_DUPLICATE_ROWS", "No duplicate database rows", "1 row in event_registrations for this participant and event", f.rows === null ? "unreadable" : `rows=${f.rows} (${JSON.stringify(f.failedReasons ?? {})})`, pick(f.rows === 1 && f.duplicateActive === 0, f.rows === null || !q), SRC.pg, at()),
      inv("IDEMPOTENT_OUTCOMES", "Repeated joins gave valid idempotent outcomes", "burst: only 202/200; repeats after confirmation: 200 CONFIRMED",
        `burst ${JSON.stringify(s.by)}; ${rep.length} repeat joins after confirmation: ${JSON.stringify(rep.map((r) => `${r.status}/${r.state}`))}`, pick(burstOk && repeatOk, rep.length === 0), SRC.http, at()),
      noUnexpectedErrors(ctx),
    ];
  },
};
