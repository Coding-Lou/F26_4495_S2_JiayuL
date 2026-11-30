import { num } from "../lib/params.js";
import { acceptedAccounted, inv, SRC, factsOf } from "../lib/verifier.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, joinSummary } from "./common.js";

export default {
  id: "S02",
  key: "flash-crowd",
  title: "Flash crowd / overselling",
  summary: "Many users with valid tokens are released at the same instant against an event with few seats. The question: can the last seat be sold twice? Redis Lua admission decides atomically; PostgreSQL stays within capacity.",
  concepts: ["atomic Lua admission", "synchronised burst", "no overselling", "business rejection vs infrastructure error"],
  warnLargeAt: 500,
  params: [
    num("users", "Users (one join each)", 200, 2, 1000, { unit: "users", presets: [40, 100, 200, 500, 1000] }),
    num("capacity", "Seats", 10, 1, 1000, { unit: "seats", presets: [10, 50, 100] }),
  ],
  presetSets: [
    { label: "40 users / 10 seats", params: { users: 40, capacity: 10 } },
    { label: "100 users / 10 seats", params: { users: 100, capacity: 10 } },
    { label: "200 users / 10 seats", params: { users: 200, capacity: 10 } },
    { label: "500 users / 50 seats", params: { users: 500, capacity: 50 } },
    { label: "1000 users / 100 seats", params: { users: 1000, capacity: 100 } },
  ],
  invariants: [
    { id: "NO_OVERSELLING", name: "No overselling", expected: "confirmed <= capacity (oversold = max(0, confirmed - capacity))" },
    { id: "NO_DUPLICATE_ACTIVE", name: "No duplicate active registrations", expected: "0" },
    { id: "REMAINING_NON_NEGATIVE", name: "Remaining inventory never negative", expected: ">= 0" },
    { id: "SEATS_FULLY_USED", name: "All seats used when enough valid requests arrived", expected: "confirmed = min(capacity, accepted)" },
    { id: "REJECTED_CONSUMED_NOTHING", name: "Rejected requests consumed nothing", expected: "no registration row and no admitted entry for a 409" },
  ],
  sourceFiles: [SOURCE_FILES.admission, SOURCE_FILES.registration, SOURCE_FILES.repo],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "The burst is synchronised inside one Node process: all requests are built and connected first and then written in one loop. The observed peak in-flight count and the release spread (first to last write) are recorded; the spread is not zero, it is the real figure.",
    "Above 500 users the load generator and the system under test compete for the same CPU; treat 1000-user figures as a statement about this machine.",
  ],
  prepare: async (ctx) => {
    await ctx.provisionUsers(ctx.params.users);
    await ctx.newEvent({ label: `S02 flash crowd ${ctx.params.users}/${ctx.params.capacity}`, capacity: ctx.params.capacity });
  },
  async warmup(ctx) {
    await ctx.fetchParticipants(ctx.params.users);
    ctx.mark(`tokens ready for ${ctx.participants.length} users`);
  },
  async run(ctx) {
    const [ev] = ctx.events;
    ctx.mark("releasing the synchronised burst");
    await ctx.joinBurst(ctx.participants.map((p) => ({ p, ev })));
    const s = joinSummary(ctx);
    ctx.mark(`burst answered: ${JSON.stringify(s.by)}`);
    await ctx.resolveUncertain();
    await ctx.finishTracking();
  },
  invariantsFor(ctx, { post, quiet }) {
    const ev = ctx.events[0];
    const f = factsOf(post, ev);
    const accepted = ctx.acceptedSet(ev).size;
    const rejected = ctx.joins.filter((j) => j.kind === "rejection").length;
    const out = [acceptedAccounted({ events: ctx.events, post, acceptedByEvent: { [ev.id]: accepted }, quiet })];
    const expectedConfirmed = Math.min(ev.capacity, accepted);
    out.push(inv("SEATS_FULLY_USED", "All seats used when enough valid requests arrived", `confirmed = min(capacity ${ev.capacity}, accepted ${accepted}) = ${expectedConfirmed}`,
      f.confirmed === null ? "confirmed count unreadable" : `confirmed=${f.confirmed}`, f.confirmed === null || quiet?.quiescent !== true ? "INCONCLUSIVE" : (f.confirmed === expectedConfirmed ? "PASS" : "FAIL"), SRC.pg, at()));
    const rowsOk = f.distinctParticipants === null ? null : f.distinctParticipants === accepted;
    out.push(inv("REJECTED_CONSUMED_NOTHING", "Rejected requests consumed nothing", `participants with a row = accepted (${accepted}); ${rejected} rejected users hold no row or admitted entry`,
      f.distinctParticipants === null ? "unreadable" : `participants with a row=${f.distinctParticipants}, admitted=${f.admitted}, seats left=${f.seatsRedis}`,
      rowsOk === null || quiet?.quiescent !== true ? "INCONCLUSIVE" : (rowsOk && f.admitted === f.activeRows ? "PASS" : "FAIL"), SRC.pg, at()));
    return out;
  },
};
