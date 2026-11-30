import { num } from "../lib/params.js";
import { inv, SRC, factsOf } from "../lib/verifier.js";
import { SOURCE_FILES, COMMON_LIMITATIONS, at, joinSummary, noUnexpectedErrors } from "./common.js";

const KINDS = [
  { key: "NOT_OPEN", label: "not yet open", code: "NOT_OPEN" },
  { key: "CLOSED", label: "registration closed", code: "CLOSED" },
  { key: "CANCELLED", label: "cancelled", code: "CANCELLED" },
  { key: "FULL", label: "full", code: "FULL" },
];

export default {
  id: "S07",
  key: "eligibility",
  title: "Eligibility",
  summary: "Concurrent users try to join events that are not yet open, closed, cancelled or full. Every attempt must be refused at admission with the right 409 code, without admitting anyone, touching inventory or leaving an unresolved registration.",
  concepts: ["eligibility decided atomically in Redis (meta hash)", "409 business rejection vs infrastructure error", "rejections change no state"],
  params: [num("users", "Concurrent users per event", 20, 2, 200, { unit: "users" })],
  presetSets: [{ label: "20 users x 4 ineligible events", params: { users: 20 } }],
  invariants: [
    { id: "CORRECT_REJECTION_CODES", name: "Each event answers its own 409 code", expected: "NOT_OPEN, CLOSED, CANCELLED, FULL" },
    { id: "NO_ADMISSION", name: "No participant was admitted", expected: "admitted set unchanged (0; 1 for the full event's filler)" },
    { id: "INVENTORY_UNCHANGED", name: "Inventory unchanged by rejected joins", expected: "Redis remaining and seats_taken equal the pre-run values" },
    { id: "NO_UNRESOLVED_REGISTRATION", name: "No unresolved registration", expected: "no new rows; status API NOT_REGISTERED for sampled rejected users" },
  ],
  sourceFiles: [SOURCE_FILES.admission, SOURCE_FILES.registration, SOURCE_FILES.admin],
  tests: ["Project/Backend/activity-service/src/test"],
  limitations: [
    ...COMMON_LIMITATIONS,
    "The closed event is created with a registration window of about 3 s and the run waits for it to pass; it is a genuinely closed window, not a status edit.",
    "COMPLETED events cannot be produced through any API, so that branch of the admission script is not exercised here.",
  ],

  async prepare(ctx) {
    await ctx.provisionUsers(ctx.params.users + 1);
    const H = 3_600_000;
    ctx.ev = {};
    ctx.ev.NOT_OPEN = await ctx.newEvent({ label: "S07 not yet open", capacity: 10, opensIn: H, closesIn: 2 * H, startsIn: 3 * H });
    ctx.ev.CLOSED = await ctx.newEvent({ label: "S07 registration closed", capacity: 10, opensIn: -H, closesIn: 3000, startsIn: H });
    ctx.ev.CANCELLED = await ctx.newEvent({ label: "S07 cancelled", capacity: 10 });
    ctx.ev.FULL = await ctx.newEvent({ label: "S07 full", capacity: 1 });
    const c = await ctx.cancelEvent(ctx.ev.CANCELLED);
    if (c !== 204) throw new Error(`could not cancel the S07 event (HTTP ${c})`);
    // Fill the full event with a filler user (user 0001) and wait for the registration to be confirmed.
    const [filler] = await ctx.fetchParticipants(1, ctx.params.users + 1);
    ctx.filler = filler;
    const j = await ctx.client.call("POST", `/api/group-events/${ctx.ev.FULL.id}/registrations`, { token: filler.token });
    if (j.status !== 202 && j.status !== 200) throw new Error(`filler join answered HTTP ${j.status}`);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const r = await ctx.client.call("GET", `/api/group-events/${ctx.ev.FULL.id}/registrations/me`, { token: filler.token });
      if (r.json?.status === "CONFIRMED") break;
      await ctx.sleep(250);
    }
    ctx.participants.length = 0; // the filler is test setup, not a participant of the measured burst
    const wait = ctx.ev.CLOSED.createdAt + 3500 - Date.now();
    if (wait > 0) await ctx.sleep(wait);
  },
  async warmup(ctx) { await ctx.fetchParticipants(ctx.params.users); },

  async run(ctx) {
    const pairs = [];
    for (const p of ctx.participants) for (const k of KINDS) pairs.push({ p, ev: ctx.ev[k.key] });
    ctx.mark(`releasing ${pairs.length} concurrent joins against 4 ineligible events`);
    await ctx.joinBurst(pairs);
    ctx.extra.s07 = { sample: [] };
    for (const k of KINDS) {
      const p = ctx.participants[0];
      const r = await ctx.status(p, ctx.ev[k.key]);
      ctx.extra.s07.sample.push({ kind: k.key, status: r.json?.status ?? `HTTP ${r.status}` });
    }
  },

  invariantsFor(ctx, { pre, post, quiet }) {
    const t = at();
    const out = [];
    const perKind = KINDS.map((k) => {
      const js = ctx.joins.filter((j) => j.ev.id === ctx.ev[k.key].id);
      const right = js.filter((j) => j.status === 409 && j.code === k.code).length;
      return { k, total: js.length, right };
    });
    out.push(inv("CORRECT_REJECTION_CODES", "Each event answers its own 409 code", "every join: 409 with NOT_OPEN / CLOSED / CANCELLED / FULL respectively",
      perKind.map((x) => `${x.k.key}: ${x.right}/${x.total}`).join("; "), perKind.every((x) => x.total > 0 && x.right === x.total) ? "PASS" : "FAIL", SRC.http, t));
    const rows = KINDS.map((k) => ({ k, pre: factsOf(pre, ctx.ev[k.key]), post: factsOf(post, ctx.ev[k.key]) }));
    const unknown = rows.some((r) => r.post.admitted === null || r.post.rows === null || r.pre.admitted === null || r.pre.rows === null);
    const adm = rows.every((r) => r.post.admitted === r.pre.admitted);
    out.push(inv("NO_ADMISSION", "No participant was admitted", "admitted set size unchanged by the burst", rows.map((r) => `${r.k.key}: ${r.pre.admitted} -> ${r.post.admitted}`).join("; "), unknown ? "INCONCLUSIVE" : adm ? "PASS" : "FAIL", SRC.redis, t));
    const invOk = rows.every((r) => r.post.seatsRedis === r.pre.seatsRedis && r.post.seatsTaken === r.pre.seatsTaken);
    out.push(inv("INVENTORY_UNCHANGED", "Inventory unchanged by rejected joins", "Redis remaining and seats_taken equal the pre-run values",
      rows.map((r) => `${r.k.key}: redis ${r.pre.seatsRedis}->${r.post.seatsRedis}, seats_taken ${r.pre.seatsTaken}->${r.post.seatsTaken}`).join("; "),
      unknown || rows.some((r) => r.post.seatsRedis === null) ? "INCONCLUSIVE" : invOk ? "PASS" : "FAIL", `${SRC.redis} + ${SRC.pg}`, t));
    const noNew = rows.every((r) => r.post.rows === r.pre.rows);
    const apiOk = (ctx.extra.s07?.sample ?? []).every((s) => s.status === "NOT_REGISTERED");
    out.push(inv("NO_UNRESOLVED_REGISTRATION", "No unresolved registration", "no new rows; status API NOT_REGISTERED for a sampled rejected user",
      `${rows.map((r) => `${r.k.key}: rows ${r.pre.rows}->${r.post.rows}`).join("; ")}; status API ${JSON.stringify(ctx.extra.s07?.sample ?? [])}`, unknown || !ctx.extra.s07 ? "INCONCLUSIVE" : noNew && apiOk ? "PASS" : "FAIL", `${SRC.pg} + ${SRC.status}`, t));
    out.push(noUnexpectedErrors(ctx));
    return out;
  },
};
