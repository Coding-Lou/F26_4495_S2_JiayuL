#!/usr/bin/env node
/*
 * Group Events API-level E2E harness (FEATURE-015). Real backend, no mocks, no dependencies.
 *
 * Runs against the real activity-service (branch Dev_activity-service, port 8084) with real
 * Keycloak tokens. Node 20+ (built-in fetch). Never commits or edits anything in the repo.
 * The full runbook is docs/features/015-group-events-integration-runbook.md.
 *
 *   E2E_USER_PASSWORD=... POSTGRES_USER=... POSTGRES_PASSWORD=... node e2e/group-events/run.mjs [--only 1,3,9]
 *
 * Required env:   E2E_USER_PASSWORD   password for the throwaway users otc-qa-<runid>-<n>
 *                                     (created through the realm's registration form; >= 8 chars)
 * Optional env:   POSTGRES_USER, POSTGRES_PASSWORD  enables the psql cross-checks and the
 *                                     test-data exception for a CANCELLED event (docker exec psql)
 *                 E2E_ACTIVITY_CONTROL  path to activity-control.sh (scenario 10 restarts ONLY
 *                                     the activity-service that script started); without it scenario 10 is NOT RUN
 *                 E2E_RUN_ID, E2E_USERS (default 6), E2E_OUT (write the JSON report there),
 *                 E2E_ACTIVITY_URL, E2E_TRAIL_URL, E2E_KEYCLOAK_URL, E2E_REDIS_CONTAINER,
 *                 E2E_POSTGRES_CONTAINER, E2E_KEEP_PAUSED (never set: Redis is always unpaused)
 * Safe by design: events use fresh random ids; it never flushes or deletes Redis keys (it only
 * pauses/unpauses the container in scenarios 9 and 9b and always unpauses); the only SQL writes
 * are UPDATE group_events SET status='CANCELLED' on events it created itself.
 * Events are created through POST /api/group-events (API only; the product UI has no create form).
 * Scenario results: PASS only when every check passed against the real backend; FAIL means the
 * backend behaved differently from docs/features/015-group-events-api-contract.md.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { TestUser } from "./keycloak.mjs";
import { api, join, me, cancel, pollStatus, sleep, healthy, dbEnabled, dbSeatsTaken, dbActiveRegistrations, dbCancelEvent, redis, redisSeats, docker, cfg } from "./helpers.mjs";

const exec = promisify(execFile);
const password = process.env.E2E_USER_PASSWORD;
if (!password) { console.error("E2E_USER_PASSWORD is required (password for the throwaway otc-qa-* users)."); process.exit(2); }
const runId = process.env.E2E_RUN_ID ?? randomBytes(3).toString("hex");
const userCount = Number(process.env.E2E_USERS ?? 6);
const only = (() => { const i = process.argv.indexOf("--only"); return i > 0 ? new Set(process.argv[i + 1].split(",")) : null; })();

const users = Array.from({ length: userCount }, (_, i) => new TestUser(`otc-qa-${runId}-${i + 1}`, password));
const events = [];
const results = [];
let trailId = null;

class Skip extends Error { constructor(status, reason) { super(reason); this.skipStatus = status; } }
const notRun = (r) => { throw new Skip("NOT RUN", r); };
const blocked = (r) => { throw new Skip("BLOCKED", r); };

const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const H = 3_600_000, D = 24 * H;

async function createEvent(owner, scenario, { title, capacity, opens = -H, closes = 7 * D, starts = 8 * D, ends = 8 * D + 2 * H }) {
  const body = { trailId, title: `[otc-qa ${runId}] ${title}`, description: `Created by e2e/group-events (scenario ${scenario}).`,
    capacity, registrationOpensAt: iso(opens), registrationClosesAt: iso(closes), startsAt: iso(starts), endsAt: iso(ends) };
  const r = await api("POST", "/api/group-events", { token: await owner.bearer(), body });
  if (r.status !== 201) throw new Error(`event creation failed: ${r.status} ${r.text.slice(0, 200)}`);
  events.push({ id: r.body.id, title: body.title, capacity, scenario });
  return r.body;
}

async function scenario(id, name, fn) {
  if (only && !only.has(String(id))) return;
  const checks = [], notes = [];
  const t = {
    check(label, ok, observed) { checks.push({ label, ok: Boolean(ok), observed }); return ok; },
    note(text) { notes.push(text); },
  };
  const t0 = Date.now();
  let status = "PASS", error = null;
  try {
    await fn(t);
    if (checks.some((c) => !c.ok)) status = "FAIL";
  } catch (e) {
    if (e instanceof Skip) { status = e.skipStatus; error = e.message; }
    else { status = "FAIL"; error = `${e.name}: ${e.message}`; }
  }
  results.push({ id, name, status, error, checks, notes, ms: Date.now() - t0 });
  console.log(`\n[${status}] S${id} ${name}${error ? `  (${error})` : ""}`);
  for (const c of checks) console.log(`   ${c.ok ? "ok  " : "FAIL"} ${c.label}${c.observed !== undefined ? `  -> ${typeof c.observed === "string" ? c.observed : JSON.stringify(c.observed)}` : ""}`);
  for (const n of notes) console.log(`   note ${n}`);
}

const brief = (r) => `${r.status}${r.code ? " " + r.code : ""}${r.body?.status ? " " + r.body.status : ""} (${r.ms} ms)`;
const needDb = () => { if (!dbEnabled) notRun("POSTGRES_USER / POSTGRES_PASSWORD not set"); };

// ----------------------------------------------------------------------------------------------
async function main() {
  console.log(`Group Events E2E run ${runId} against ${cfg.activity}; users ${userCount}; psql ${dbEnabled ? "on" : "off"}`);
  const health = await healthy(5000);
  if (!health) { console.error("activity-service is not healthy on " + cfg.activity); process.exit(2); }
  const trails = await (await fetch(cfg.trail + "/api/trails")).json();
  trailId = trails[0]?.id;
  if (!trailId) { console.error("no curated trail from GET /api/trails"); process.exit(2); }
  await users[0].bearer();
  console.log(`primary user ${users[0].username} ready; trail ${trailId}`);

  await scenario(0, "Test-data setup: create events through the API (and creation validation)", async (t) => {
    const ev = await createEvent(users[0], 0, { title: "setup probe", capacity: 4 });
    t.check("POST /api/group-events -> 201 with the event", ev.id && ev.capacity === 4 && ev.seatsTaken === 0 && ev.status === "OPEN", ev);
    t.check("response carries no registration window fields", !("registrationOpensAt" in ev) && !("registrationClosesAt" in ev), Object.keys(ev));
    const past = await api("POST", "/api/group-events", { token: await users[0].bearer(), body: { trailId, title: "x", capacity: 1, registrationOpensAt: iso(-2 * H), registrationClosesAt: iso(-H), startsAt: iso(-H / 2), endsAt: iso(H) } });
    t.check("startsAt in the past -> 400 VALIDATION_ERROR", past.status === 400 && past.code === "VALIDATION_ERROR", brief(past));
    const noTrail = await api("POST", "/api/group-events", { token: await users[0].bearer(), body: { trailId: "00000000-0000-4000-8000-000000000000", title: "x", capacity: 1, registrationOpensAt: iso(-H), registrationClosesAt: iso(D), startsAt: iso(2 * D), endsAt: iso(3 * D) } });
    t.check("unknown trail -> 404 TRAIL_NOT_FOUND", noTrail.status === 404 && noTrail.code === "TRAIL_NOT_FOUND", brief(noTrail));
  });

  await scenario(1, "Successful join: 202 QUEUED then CONFIRMED", async (t) => {
    const ev = await createEvent(users[0], 1, { title: "join", capacity: 5 });
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("POST join -> 202 { status: QUEUED, registration: null }", j.status === 202 && j.body?.status === "QUEUED" && j.body?.registration === null, brief(j));
    const p = await pollStatus(ev.id, tok, (s) => s === "CONFIRMED");
    t.check("status reaches CONFIRMED", p.reached, `${p.reached ? "CONFIRMED" : p.last?.body?.status} after ${p.ms} ms / ${p.reads} reads (100 ms interval)`);
    const reg = p.last?.body?.registration;
    t.check("registration has id, eventId, status CONFIRMED, createdAt", reg?.id && reg.eventId === ev.id && reg.status === "CONFIRMED" && reg.createdAt, reg);
    t.note(`observed latency POST 202 -> CONFIRMED: ~${p.ms} ms (poller delay is 1000 ms)`);
    if (dbEnabled) {
      t.check("db seats_taken === 1, active registrations === 1", (await dbSeatsTaken(ev.id)) === 1 && (await dbActiveRegistrations(ev.id)) === 1);
      t.check("redis seat counter === capacity - 1", (await redisSeats(ev.id)) === "4", await redisSeats(ev.id));
    }
  });

  await scenario(2, "Duplicate join: idempotent, seat counted once", async (t) => {
    const ev = await createEvent(users[0], 2, { title: "duplicate", capacity: 5 });
    const tok = await users[0].bearer();
    const j1 = await join(ev.id, tok);
    const j2 = await join(ev.id, tok);
    t.check("first join -> 202 QUEUED", j1.status === 202 && j1.body?.status === "QUEUED", brief(j1));
    t.check("immediate second join -> no error; current state (QUEUED 202 or CONFIRMED 200)", (j2.status === 202 && j2.body?.status === "QUEUED") || (j2.status === 200 && j2.body?.status === "CONFIRMED"), brief(j2));
    const p = await pollStatus(ev.id, tok, (s) => s === "CONFIRMED");
    t.check("reaches CONFIRMED once", p.reached, `${p.ms} ms`);
    const j3 = await join(ev.id, tok);
    t.check("join after CONFIRMED -> 200 CONFIRMED with the same registration id", j3.status === 200 && j3.body?.status === "CONFIRMED" && j3.body.registration?.id === p.last.body.registration.id, brief(j3));
    if (dbEnabled) {
      t.check("db seats_taken === 1 (not double counted)", (await dbSeatsTaken(ev.id)) === 1, await dbSeatsTaken(ev.id));
      t.check("db active registrations === 1", (await dbActiveRegistrations(ev.id)) === 1, await dbActiveRegistrations(ev.id));
      t.check("redis seat counter === capacity - 1", (await redisSeats(ev.id)) === "4", await redisSeats(ev.id));
    } else t.note("psql cross-check skipped: no POSTGRES_* env");
  });

  await scenario(3, "Concurrent requests for the last seat", async (t) => {
    if (users.length < 2) notRun("fewer than 2 throwaway users configured (E2E_USERS)");
    const ev = await createEvent(users[0], 3, { title: "last seat", capacity: 1 });
    const toks = [];
    for (const u of users) toks.push(await u.bearer());
    const rs = await Promise.all(toks.map((tok) => join(ev.id, tok)));
    const accepted = rs.map((r, i) => ({ r, i })).filter((x) => x.r.status === 202);
    const full = rs.filter((r) => r.status === 409 && r.code === "FULL");
    t.check(`exactly one 202 among ${users.length} simultaneous joins`, accepted.length === 1, rs.map(brief));
    t.check(`the other ${users.length - 1} get 409 FULL`, full.length === users.length - 1, `${full.length} x 409 FULL`);
    if (accepted.length === 1) {
      const p = await pollStatus(ev.id, toks[accepted[0].i], (s) => s === "CONFIRMED");
      t.check("the admitted user reaches CONFIRMED", p.reached, `${p.ms} ms`);
    }
    const others = [];
    for (let i = 0; i < users.length; i++) if (!accepted.some((a) => a.i === i)) others.push((await me(ev.id, toks[i])).body?.status);
    t.check("every rejected user reads NOT_REGISTERED", others.every((s) => s === "NOT_REGISTERED"), others);
    if (dbEnabled) t.check("db seats_taken === 1 and active registrations === 1", (await dbSeatsTaken(ev.id)) === 1 && (await dbActiveRegistrations(ev.id)) === 1);
  });

  await scenario(4, "Full event: 409 FULL", async (t) => {
    if (users.length < 2) notRun("fewer than 2 throwaway users configured");
    const ev = await createEvent(users[0], 4, { title: "full", capacity: 1 });
    const a = await users[0].bearer(), b = await users[1].bearer();
    await join(ev.id, a);
    await pollStatus(ev.id, a, (s) => s === "CONFIRMED");
    const j = await join(ev.id, b);
    t.check("second user join -> 409 FULL", j.status === 409 && j.code === "FULL", brief(j));
    t.check("problem+json shape (title/status/detail/instance)", j.body?.status === 409 && typeof j.body?.detail === "string" && typeof j.body?.instance === "string", Object.keys(j.body ?? {}));
    t.check("rejected user status NOT_REGISTERED", (await me(ev.id, b)).body?.status === "NOT_REGISTERED");
    const again = await join(ev.id, a);
    t.check("the registered user joining again -> 200 CONFIRMED (not FULL)", again.status === 200 && again.body?.status === "CONFIRMED", brief(again));
  });

  await scenario(7, "Status recovery without polling; repeated reads consistent", async (t) => {
    const ev = await createEvent(users[0], 7, { title: "recovery", capacity: 5 });
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    const first = await me(ev.id, tok);
    t.check("join 202, then an immediate status read returns QUEUED or CONFIRMED", j.status === 202 && ["QUEUED", "CONFIRMED"].includes(first.body?.status), `${brief(j)} then ${brief(first)}`);
    const seq = [first.body.status];
    for (let i = 0; i < 6; i++) { await sleep(300); seq.push((await me(ev.id, tok)).body?.status); }
    const firstConfirmed = seq.indexOf("CONFIRMED");
    t.check("sequence is monotonic (never leaves CONFIRMED once reached)", firstConfirmed === -1 || seq.slice(firstConfirmed).every((s) => s === "CONFIRMED"), seq);
    const p = await pollStatus(ev.id, tok, (s) => s === "CONFIRMED");
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push((await me(ev.id, tok)).body?.registration?.id);
    t.check("5 repeated reads after CONFIRMED return the same registration id", p.reached && new Set(ids).size === 1 && ids[0], ids[0]);
    {
      users[0].token = null; // a fresh token = a reload / new tab
      const r = await me(ev.id, await users[0].bearer());
      t.check("a fresh session (new token) reads the same state", r.body?.registration?.id === ids[0], brief(r));
    }
  });

  await scenario(8, "Cancel: 204, NOT_REGISTERED, idempotent, seat released, re-join", async (t) => {
    if (users.length < 2) notRun("fewer than 2 throwaway users configured");
    const ev = await createEvent(users[0], 8, { title: "cancel", capacity: 2 });
    const a = await users[0].bearer(), b = await users[1].bearer();
    await join(ev.id, a);
    await pollStatus(ev.id, a, (s) => s === "CONFIRMED");
    const d1 = await cancel(ev.id, a);
    t.check("DELETE confirmed registration -> 204", d1.status === 204, brief(d1));
    const s = await me(ev.id, a);
    t.check("status then NOT_REGISTERED with registration null", s.status === 200 && s.body?.status === "NOT_REGISTERED" && s.body?.registration === null, brief(s));
    const d2 = await cancel(ev.id, a);
    t.check("second DELETE still 204", d2.status === 204, brief(d2));
    const d3 = await cancel(ev.id, b);
    t.check("DELETE with nothing to cancel (never joined) -> 204", d3.status === 204, brief(d3));
    if (dbEnabled) {
      t.check("db seats_taken back to 0; no active registration", (await dbSeatsTaken(ev.id)) === 0 && (await dbActiveRegistrations(ev.id)) === 0);
      t.check("redis seat counter back to capacity (2)", (await redisSeats(ev.id)) === "2", await redisSeats(ev.id));
    }
    const rj = await join(ev.id, a);
    t.check("re-join after cancel -> 202 QUEUED", rj.status === 202 && rj.body?.status === "QUEUED", brief(rj));
    const p = await pollStatus(ev.id, a, (st) => st === "CONFIRMED");
    t.check("re-join reaches CONFIRMED", p.reached, `${p.ms} ms`);
    if (dbEnabled) t.check("db seats_taken === 1 after re-join", (await dbSeatsTaken(ev.id)) === 1);
  });

  await scenario(11, "Error handling: unknown event, malformed id, no / bad token", async (t) => {
    const tok = await users[0].bearer();
    const unknown = "00000000-0000-4000-8000-0000000000ee";
    const j = await join(unknown, tok), s = await me(unknown, tok), c = await cancel(unknown, tok);
    t.check("join unknown event -> 404 EVENT_NOT_FOUND", j.status === 404 && j.code === "EVENT_NOT_FOUND", brief(j));
    t.check("status unknown event -> 404 EVENT_NOT_FOUND", s.status === 404 && s.code === "EVENT_NOT_FOUND", brief(s));
    t.check("cancel unknown event -> 404 EVENT_NOT_FOUND", c.status === 404 && c.code === "EVENT_NOT_FOUND", brief(c));
    const bad = await Promise.all([join("not-a-uuid", tok), me("not-a-uuid", tok), cancel("not-a-uuid", tok)]);
    t.check("malformed id -> 400 on join/status/cancel (Spring default, no code)", bad.every((r) => r.status === 400 && r.code === null), bad.map(brief));
    const ev = events[0].id;
    const noTok = await Promise.all([join(ev, undefined), me(ev, undefined), cancel(ev, undefined)]);
    t.check("no token -> 401 on join/status/cancel", noTok.every((r) => r.status === 401), noTok.map(brief));
    const badTok = await Promise.all([join(ev, "garbage"), me(ev, "garbage")]);
    t.check("invalid token -> 401", badTok.every((r) => r.status === 401), badTok.map(brief));
  });

  // ---- Redis outage: pause / unpause only (never flush or delete) -------------------------------
  const unpause = async () => { try { await docker("unpause", cfg.redisContainer); } catch { /* already running */ } };
  const onSignal = async () => { await unpause(); process.exit(130); };
  process.on("SIGINT", onSignal); process.on("SIGTERM", onSignal);

  await scenario(9, "503 handling while Redis is paused", async (t) => {
    const ev = await createEvent(users[0], 9, { title: "redis outage", capacity: 5 });
    const a = await users[0].bearer(), b = await (users[1] ?? users[0]).bearer();
    await join(ev.id, a);
    await pollStatus(ev.id, a, (s) => s === "CONFIRMED");
    let during = {};
    try {
      await docker("pause", cfg.redisContainer);
      during.join = await join(ev.id, b);
      during.me = await me(ev.id, b);
      during.meConfirmed = await me(ev.id, a);
    } finally { await unpause(); }
    t.check("join while Redis paused -> 503 REDIS_ADMISSION_UNAVAILABLE", during.join.status === 503 && during.join.code === "REDIS_ADMISSION_UNAVAILABLE", brief(during.join));
    t.check("status (user without a database registration) while paused -> 503 REDIS_ADMISSION_UNAVAILABLE", during.me.status === 503 && during.me.code === "REDIS_ADMISSION_UNAVAILABLE", brief(during.me));
    t.note(`status for a user who already has a CONFIRMED database registration, Redis paused: ${brief(during.meConfirmed)} (answered from Postgres)`);
    const t0 = Date.now();
    let rec = null;
    while (Date.now() - t0 < 20_000) { rec = await me(ev.id, b); if (rec.status === 200) break; await sleep(500); }
    t.check("after unpause the service recovers (status 200)", rec?.status === 200, `${brief(rec)} after ${Date.now() - t0} ms`);
    const j = await join(ev.id, b);
    t.check("a join after recovery succeeds (202)", j.status === 202, brief(j));
    const pr = await pollStatus(ev.id, b, (st) => st === "CONFIRMED", { timeoutMs: 10_000 });
    t.note(`OBSERVATION (not asserted): after a join AND a status read were both answered 503 during the outage, user b's request ends ${pr.reached ? "CONFIRMED" : pr.last?.body?.status} after ${pr.ms} ms`);
  });

  await scenario("9b", "Cancel while Redis is paused (consistency observation)", async (t) => {
    const ev = await createEvent(users[0], "9b", { title: "cancel during outage", capacity: 3 });
    const a = await users[0].bearer();
    await join(ev.id, a);
    await pollStatus(ev.id, a, (s) => s === "CONFIRMED");
    let d;
    try { await docker("pause", cfg.redisContainer); d = await cancel(ev.id, a); } finally { await unpause(); }
    t.check("DELETE while paused -> 204 (database cancel succeeds)", d.status === 204, brief(d));
    await sleep(1500);
    const s = await me(ev.id, a);
    t.check("after recovery status is NOT_REGISTERED", s.body?.status === "NOT_REGISTERED", brief(s));
    if (dbEnabled) {
      t.check("redis seat counter restored to capacity (3)", (await redisSeats(ev.id)) === "3", await redisSeats(ev.id));
      t.check("db seats_taken === 0", (await dbSeatsTaken(ev.id)) === 0);
    }
    const rj = await join(ev.id, a);
    t.check("re-join after that cancel -> 202 and CONFIRMED", rj.status === 202 && (await pollStatus(ev.id, a, (x) => x === "CONFIRMED")).reached, brief(rj));
  });

  await scenario("9c", "Processing after a Redis outage (observation of backend recovery behavior)", async (t) => {
    if (users.length < 4) notRun("needs at least 4 throwaway users");
    const ev = await createEvent(users[0], "9c", { title: "post-outage processing", capacity: 5 });
    const [b, c, d] = [await users[1].bearer(), await users[2].bearer(), await users[3].bearer()];
    let j503;
    try { await docker("pause", cfg.redisContainer); j503 = await join(ev.id, b); } finally { await unpause(); }
    t.check("join during the outage -> 503", j503.status === 503, brief(j503));
    const first = await me(ev.id, b);
    t.note(`user b (503 during outage): first status read right after unpause = ${brief(first)} (a 503 join may still have been executed by Redis once it resumed)`);
    const pb = await pollStatus(ev.id, b, (st) => st === "CONFIRMED", { timeoutMs: 10_000 });
    t.check("the 503 user ends CONFIRMED or NOT_REGISTERED within 10 s (never stuck QUEUED)", pb.reached || pb.last?.body?.status === "NOT_REGISTERED", `${pb.last?.body?.status} after ${pb.ms} ms`);
    await sleep(3000);
    const jc = await join(ev.id, c);
    const pc = await pollStatus(ev.id, c, (st) => st === "CONFIRMED", { timeoutMs: 10_000 });
    t.check("a join 3 s after recovery (user c) reaches CONFIRMED", jc.status === 202 && pc.reached, `${brief(jc)}; ${pc.last?.body?.status} after ${pc.ms} ms`);
    const jd = await join(ev.id, d);
    const pd = await pollStatus(ev.id, d, (st) => st === "CONFIRMED", { timeoutMs: 10_000 });
    t.check("a second later join (user d) reaches CONFIRMED (poller still working)", jd.status === 202 && pd.reached, `${brief(jd)}; ${pd.last?.body?.status} after ${pd.ms} ms`);
    t.note(`stream group: ${(await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ")}`);
  });

  await scenario(10, "Delayed async processing: poller off then on", async (t) => {
    const ctl = process.env.E2E_ACTIVITY_CONTROL;
    if (!ctl) notRun("E2E_ACTIVITY_CONTROL not set (path to activity-control.sh)");
    const ev = await createEvent(users[0], 10, { title: "delayed processing", capacity: 3 });
    const a = await users[0].bearer();
    try {
      await exec(ctl, ["poller-off"]);
      t.check("activity-service healthy again with the poller disabled", await healthy(90_000));
      const a2 = await users[0].bearer();
      const j = await join(ev.id, a2);
      t.check("join -> 202 QUEUED", j.status === 202 && j.body?.status === "QUEUED", brief(j));
      const seen = [];
      for (let i = 0; i < 6; i++) { await sleep(1000); seen.push((await me(ev.id, a2)).body?.status); }
      t.check("status stays QUEUED for 6 s (no processing)", seen.every((s) => s === "QUEUED"), seen);
      const d = await cancel(ev.id, a2);
      const afterCancel = await me(ev.id, a2);
      t.check("DELETE while QUEUED -> 204 and the QUEUED admission is unaffected", d.status === 204 && afterCancel.body?.status === "QUEUED", `${brief(d)} then ${brief(afterCancel)}`);
      const dup = await join(ev.id, a2);
      t.check("duplicate join while QUEUED -> 202 QUEUED", dup.status === 202 && dup.body?.status === "QUEUED", brief(dup));
      t.note(`stream groupevent:registrations XLEN=${await redis("XLEN", "groupevent:registrations")}; group info: ${(await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ")}`);
      if (dbEnabled) t.check("db seats_taken === 0 while unprocessed", (await dbSeatsTaken(ev.id)) === 0);
    } finally {
      await exec(ctl, ["poller-on"]);
    }
    t.check("activity-service healthy again with the poller enabled", await healthy(90_000));
    const a3 = await users[0].bearer();
    const t0 = Date.now();
    const p = await pollStatus(ev.id, a3, (s) => s === "CONFIRMED", { timeoutMs: 30_000 });
    t.check("after the poller restarts the queued request reaches CONFIRMED (unprocessed stream record is consumed)", p.reached, `${p.reached ? "CONFIRMED" : p.last?.body?.status} after ${Date.now() - t0} ms`);
    t.note(`group info after: ${(await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ")}`);
    if (dbEnabled) t.check("db seats_taken === 1 after processing", (await dbSeatsTaken(ev.id)) === 1);
  });

  // The next two scenarios create admissions the background processor cannot complete. They run
  // last and isolated (one admission each, a pause between) so they cannot affect other scenarios.
  await scenario(5, "Cancelled event: join expected 409 CANCELLED", async (t) => {
    needDb();
    const ev = await createEvent(users[0], 5, { title: "cancelled event", capacity: 3 });
    await dbCancelEvent(ev.id); // documented test-data exception: no cancel endpoint exists
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("join -> 409 CANCELLED", j.status === 409 && j.code === "CANCELLED", brief(j));
    if (j.status === 202) {
      const seen = [];
      for (let i = 0; i < 8; i++) { await sleep(1000); seen.push((await me(ev.id, tok)).body?.status); }
      t.note(`OBSERVED: join was admitted (202 QUEUED) and the status over the next 8 s was ${JSON.stringify(seen)}`);
      t.note(`db seats_taken=${await dbSeatsTaken(ev.id)} active registrations=${await dbActiveRegistrations(ev.id)} redis seats=${await redisSeats(ev.id)}`);
    }
    await sleep(3000);
  });

  await scenario(6, "Closed registration window: join expected 409 CLOSED (and NOT_OPEN)", async (t) => {
    const ev = await createEvent(users[0], 6, { title: "closed window", capacity: 3, opens: -2 * H, closes: 4000, starts: H, ends: 2 * H });
    await sleep(6000);
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("window closed 2 s ago -> join 409 CLOSED", j.status === 409 && j.code === "CLOSED", brief(j));
    if (j.status === 202) {
      const seen = [];
      for (let i = 0; i < 8; i++) { await sleep(1000); seen.push((await me(ev.id, tok)).body?.status); }
      t.note(`OBSERVED (closed window): join admitted 202 QUEUED; status over 8 s ${JSON.stringify(seen)}`);
      if (dbEnabled) t.note(`db seats_taken=${await dbSeatsTaken(ev.id)} active registrations=${await dbActiveRegistrations(ev.id)}`);
    }
    await sleep(3000);
    const ev2 = await createEvent(users[0], 6, { title: "not open yet", capacity: 3, opens: H, closes: 2 * H, starts: 3 * H, ends: 4 * H });
    const j2 = await join(ev2.id, tok);
    t.check("registration opens in 1 h -> join 409 NOT_OPEN", j2.status === 409 && j2.code === "NOT_OPEN", brief(j2));
    if (j2.status === 202) {
      const seen = [];
      for (let i = 0; i < 5; i++) { await sleep(1000); seen.push((await me(ev2.id, tok)).body?.status); }
      t.note(`OBSERVED (not yet open): join admitted 202 QUEUED; status over 5 s ${JSON.stringify(seen)}`);
    }
  });
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error("FATAL", e); }
finally {
  try { await docker("unpause", cfg.redisContainer); } catch { /* not paused */ }
  const paused = await exec("docker", ["inspect", "-f", "{{.State.Paused}}", cfg.redisContainer]).then((r) => r.stdout.trim()).catch(() => "unknown");
  results.sort((x, y) => String(x.id).localeCompare(String(y.id), undefined, { numeric: true }));
  console.log(`\n==== SUMMARY run ${runId} (redis paused after run: ${paused}) ====`);
  for (const r of results) console.log(`${r.status.padEnd(8)} S${String(r.id).padEnd(3)} ${r.name}${r.error ? "  [" + r.error + "]" : ""}`);
  console.log("\nEvents created:");
  for (const e of events) console.log(`  ${e.id}  cap=${e.capacity}  S${e.scenario}  ${e.title}`);
  console.log("Users: " + users.map((u) => u.username).join(", "));
  if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, JSON.stringify({ runId, results, events, users: users.map((u) => u.username) }, null, 2));
  process.exitCode = fatal || results.some((r) => r.status === "FAIL") ? 1 : 0;
}
