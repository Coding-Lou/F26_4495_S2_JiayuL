import { num } from "../lib/params.js";
import { inv, SRC, factsOf, takeSnapshot, waitQuiescent } from "../lib/verifier.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, noUnexpectedErrors } from "./common.js";
import { PATH } from "../lib/api.js";

export default {
  id: "S08",
  key: "cancel-and-rebook",
  title: "Cancellation and rebooking",
  summary: "An event is filled and confirmed; one participant cancels. The seat must be released exactly once (PostgreSQL and Redis), a waiting user must then be able to take it, a repeated cancel must change nothing, and a cancel racing a new registration must never oversell.",
  concepts: ["guarded release (SREM then INCR)", "idempotent cancel (204)", "released seat is allocatable", "cancel / register race"],
  params: [
    num("capacity", "Seats", 10, 2, 100, { unit: "seats" }),
    num("raceRounds", "Cancel-versus-join races", 3, 0, 20, { unit: "rounds" }),
  ],
  crossCheck: (v) => (v.raceRounds > v.capacity - 1 ? ["raceRounds must be at most capacity - 1"] : []),
  presetSets: [{ label: "10 seats, 3 races", params: { capacity: 10, raceRounds: 3 } }],
  invariants: [
    { id: "RELEASE_VERIFIED", name: "A cancel releases exactly one seat", expected: "after cancel: seats_taken = N-1 and Redis remaining = 1" },
    { id: "RELEASED_SEAT_ALLOCATABLE", name: "A released seat can be allocated", expected: "a waiting user is admitted (202) and CONFIRMED; remaining = 0" },
    { id: "NO_DOUBLE_RELEASE", name: "Repeated cancel does not release twice", expected: "DELETE answers 204 and inventory is unchanged" },
    { id: "NO_OVERSELLING", name: "No overselling during the races", expected: "confirmed <= capacity" },
  ],
  sourceFiles: [SOURCE_FILES.registration, SOURCE_FILES.release, SOURCE_FILES.repo],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "Cancelling a registration that is still QUEUED is a documented no-op in this product (nothing is released until the registration is persisted); this scenario cancels CONFIRMED registrations only and does not change that behaviour.",
    "Cancel releases PostgreSQL inventory in the committed transaction and Redis inventory right after it; a short convergence window exists and is polled, not assumed.",
  ],

  async prepare(ctx) {
    const N = ctx.params.capacity, R = ctx.params.raceRounds;
    await ctx.provisionUsers(N + 1 + R);
    await ctx.newEvent({ label: "S08 cancel and rebook", capacity: N });
  },
  async warmup(ctx) { await ctx.fetchParticipants(ctx.params.capacity + 1 + ctx.params.raceRounds); await ctx.client.warm(4); },

  async run(ctx) {
    const N = ctx.params.capacity, R = ctx.params.raceRounds;
    const [ev] = ctx.events;
    const P = ctx.participants;
    const fillers = P.slice(0, N), waiting = P[N], racers = P.slice(N + 1);
    const x = ctx.extra.s08 = { races: [] };
    const waitFor = async (fn, ms = 30_000) => { const d = Date.now() + ms; while (Date.now() < d && !ctx.stopped) { const v = await fn(); if (v) return v; await ctx.sleep(250); } return null; };
    const facts = async () => factsOf(await takeSnapshot(ctx.deps, ctx.events), ev);
    const confirmedAll = async (n) => waitFor(async () => { const f = await facts(); return f.confirmed === n && f.seatsTaken === n ? f : null; });

    ctx.mark(`filling the event: ${N} users join`);
    for (const p of fillers) { if (ctx.stopped) return; await ctx.join(p, ev); }
    await ctx.finishTracking();
    x.filled = await confirmedAll(N);
    ctx.mark(x.filled ? `${N}/${N} confirmed` : "the event did not fill within the time limit");
    if (!x.filled) return;

    const j = await ctx.join(waiting, ev, { track: false });
    x.fullJoin = { status: j.res.status, code: j.res.code };
    ctx.mark(`waiting user joins the full event: ${j.res.status} ${j.res.code ?? ""}`);

    ctx.mark("participant 1 cancels (DELETE)");
    const c = await ctx.cancelRegistration(fillers[0], ev);
    x.cancel = { status: c.status };
    x.released = await waitFor(async () => { const f = await facts(); return f.seatsTaken === N - 1 && f.seatsRedis === 1 ? f : null; }, 15_000);
    ctx.mark(x.released ? "seat released: seats_taken and Redis remaining agree (N-1 / 1)" : "release not observed in both stores");

    const rb = await ctx.join(waiting, ev);
    x.rebook = { status: rb.res.status, state: rb.res.json?.status ?? null };
    x.rebooked = await waitFor(async () => { const r = await ctx.status(waiting, ev); return r.json?.status === "CONFIRMED" ? true : null; }, 20_000);
    ctx.mark(`waiting user ${x.rebooked ? "CONFIRMED" : "not confirmed"} after the release`);
    x.afterRebook = await confirmedAll(N);

    // Repeat the cancel of participant 1: idempotent, no second release.
    const before = await facts();
    const again = [];
    for (let i = 0; i < 3; i++) { const r = await ctx.cancelRegistration(fillers[0], ev); again.push(r.status); }
    await ctx.sleep(700);
    const after = await facts();
    x.repeat = { statuses: again, before: { seatsRedis: before.seatsRedis, seatsTaken: before.seatsTaken, confirmed: before.confirmed }, after: { seatsRedis: after.seatsRedis, seatsTaken: after.seatsTaken, confirmed: after.confirmed } };

    // Races: cancel one confirmed filler while another user joins at the same moment.
    for (let i = 0; i < R && !ctx.stopped; i++) {
      const canceller = fillers[1 + i], joiner = racers[i];
      if (!canceller || !joiner) break;
      const cancelReq = ctx.client.prepare("DELETE", PATH.join(ev.id), { token: canceller.token });
      const joinReq = ctx.client.prepare("POST", PATH.join(ev.id), { token: joiner.token });
      await Promise.all([cancelReq.ready, joinReq.ready]);
      ctx.stats.begin();
      const [cr, jr] = await Promise.all([cancelReq.send(), joinReq.send().then((r) => { r.kind = ctx.stats.end(r); return r; })]);
      ctx.recordJoin(joiner, ev, jr, { track: false });
      let retried = null;
      if (jr.status === 409) { const r2 = await ctx.join(joiner, ev, { track: false }); retried = r2.res.status; }
      x.races.push({ cancel: cr.status, join: jr.status, joinCode: jr.code, retriedJoin: retried });
      const f = await facts();
      if (f.confirmed !== null && f.confirmed > N) x.oversoldDuringRace = true;
    }
    if (R) ctx.mark(`races: ${JSON.stringify(x.races.map((r) => `cancel ${r.cancel} / join ${r.join}${r.retriedJoin ? " then " + r.retriedJoin : ""}`))}`);
  },

  invariantsFor(ctx, { post, quiet }) {
    const x = ctx.extra.s08;
    const t = at();
    const [ev] = ctx.events;
    if (!x || !x.filled) return [inv("RELEASE_VERIFIED", "A cancel releases exactly one seat", "event filled first", "the event did not fill (or the run was stopped)", "INCONCLUSIVE", SRC.pg, t)];
    const N = ctx.params.capacity;
    const f = factsOf(post, ev);
    const out = [
      inv("RELEASE_VERIFIED", "A cancel releases exactly one seat", `HTTP 204; seats_taken = ${N - 1} and Redis remaining = 1`,
        `DELETE answered ${x.cancel?.status}; ${x.released ? `seats_taken=${x.released.seatsTaken}, redis remaining=${x.released.seatsRedis}` : "release not observed in both stores"}`, x.cancel?.status === 204 && x.released ? "PASS" : "FAIL", `${SRC.pg} + ${SRC.redis}`, t),
      inv("RELEASED_SEAT_ALLOCATABLE", "A released seat can be allocated", "full event answered 409 FULL; after the cancel the waiting user got 202/200 and became CONFIRMED; remaining = 0",
        `before: ${x.fullJoin?.status} ${x.fullJoin?.code ?? ""}; after: ${x.rebook?.status}, confirmed=${x.rebooked ? "yes" : "no"}; confirmed=${x.afterRebook?.confirmed ?? "N/A"}, remaining=${x.afterRebook?.seatsRedis ?? "N/A"}`,
        x.fullJoin?.status === 409 && x.fullJoin?.code === "FULL" && (x.rebook?.status === 202 || x.rebook?.status === 200) && x.rebooked && x.afterRebook?.seatsRedis === 0 ? "PASS" : "FAIL", `${SRC.http} + ${SRC.status} + ${SRC.redis}`, t),
      inv("NO_DOUBLE_RELEASE", "Repeated cancel does not release twice", "DELETE answers 204 each time and inventory is unchanged",
        `answers ${JSON.stringify(x.repeat?.statuses)}; before ${JSON.stringify(x.repeat?.before)}, after ${JSON.stringify(x.repeat?.after)}`,
        x.repeat && x.repeat.statuses.every((s) => s === 204) && JSON.stringify(x.repeat.before) === JSON.stringify(x.repeat.after) ? "PASS" : "FAIL", `${SRC.http} + ${SRC.redis} + ${SRC.pg}`, t),
    ];
    if (x.races.length) {
      const okRace = x.races.every((r) => r.cancel === 204 && (r.join === 202 || r.join === 200 || (r.join === 409 && r.joinCode === "FULL")));
      out.push(inv("RACE_OUTCOMES_VALID", "Cancel/join races ended in valid outcomes", "cancel 204; join 202/200 or 409 FULL; never oversold",
        `${x.races.map((r) => `cancel ${r.cancel}/join ${r.join}${r.retriedJoin ? "->" + r.retriedJoin : ""}`).join("; ")}${x.oversoldDuringRace ? "; OVERSOLD observed" : ""}`, okRace && !x.oversoldDuringRace ? "PASS" : "FAIL", SRC.http, t));
    }
    out.push(noUnexpectedErrors(ctx));
    return out;
  },
};
