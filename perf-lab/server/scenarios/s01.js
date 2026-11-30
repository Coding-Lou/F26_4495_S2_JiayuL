import { num } from "../lib/params.js";
import { acceptedAccounted, inv, SRC } from "../lib/verifier.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, joinSummary, noUnexpectedErrors } from "./common.js";

export default {
  id: "S01",
  key: "baseline",
  title: "Baseline",
  summary: "A modest group registers once each for an event with plenty of seats. Establishes the healthy reference: every admission is fulfilled, nothing is duplicated, inventory converges.",
  concepts: ["Redis Lua admission", "Redis Streams fulfilment", "PostgreSQL authoritative registration", "inventory convergence"],
  params: [
    num("users", "Users", 20, 1, 200, { unit: "users", presets: [10, 20, 50, 100] }),
    num("capacity", "Seats", 100, 1, 1000, { unit: "seats", presets: [20, 100, 500] }),
    num("paceMs", "Pause between joins", 50, 0, 1000, { unit: "ms", step: 10 }),
  ],
  presetSets: [{ label: "20 users / 100 seats", params: { users: 20, capacity: 100, paceMs: 50 } }, { label: "smoke 10 users / 20 seats", params: { users: 10, capacity: 20, paceMs: 20 } }],
  invariants: [
    { id: "ALL_ACCEPTED_TERMINAL", name: "Every accepted request reached a terminal state", expected: "no QUEUED/PENDING work remains" },
    { id: "NO_DUPLICATE_ACTIVE", name: "No duplicate active registrations", expected: "0" },
    { id: "NO_OVERSELLING", name: "No overselling", expected: "confirmed <= capacity" },
    { id: "INVENTORY_REDIS", name: "Redis inventory converged", expected: "seatsRedis + confirmed = capacity" },
    { id: "INVENTORY_PG", name: "PostgreSQL inventory converged", expected: "seats_taken = confirmed" },
  ],
  sourceFiles: [SOURCE_FILES.admission, SOURCE_FILES.consumer, SOURCE_FILES.fulfilment],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [...COMMON_LIMITATIONS, "Fulfilment is bounded by the consumer poll cycle (one poll per second, batch of 10 entries); the measured fulfilment latency therefore includes up to one poll delay."],

  async prepare(ctx) {
    await ctx.provisionUsers(ctx.params.users);
    await ctx.newEvent({ label: "S01 baseline", capacity: ctx.params.capacity });
  },
  async warmup(ctx) {
    await ctx.fetchParticipants(ctx.params.users);
    await ctx.client.warm(4);
  },
  async run(ctx) {
    const [ev] = ctx.events;
    let i = 0;
    for (const p of ctx.participants) {
      if (ctx.stopped) break;
      await ctx.join(p, ev);
      ctx.progress("RUNNING", ++i, ctx.participants.length, "Joining");
      if (ctx.params.paceMs) await ctx.sleep(ctx.params.paceMs);
    }
    await ctx.resolveUncertain();
    await ctx.finishTracking();
  },
  invariantsFor(ctx, { post, quiet }) {
    const s = joinSummary(ctx);
    const acceptedByEvent = Object.fromEntries(ctx.events.map((e) => [e.id, ctx.acceptedSet(e).size]));
    return [
      acceptedAccounted({ events: ctx.events, post, acceptedByEvent, quiet }),
      inv("ALL_JOINS_ACCEPTED", "Every join answered 202/200", "every response is 202 or 200 (capacity exceeds users)", `${s.accepted} of ${s.total} accepted; by status ${JSON.stringify(s.by)}`, s.accepted === s.total && !ctx.stopped ? "PASS" : (ctx.stopped ? "INCONCLUSIVE" : "FAIL"), SRC.http, at()),
      noUnexpectedErrors(ctx),
    ];
  },
};
