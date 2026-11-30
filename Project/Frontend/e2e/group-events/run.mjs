#!/usr/bin/env node
/*
 * Group Events API-level E2E harness (FEATURE-015). Real backend, no mocks, no dependencies.
 *
 * Runs against the real activity-service (branch Dev_Capstone_Final, port 8084) with real Keycloak
 * tokens, real Postgres and real Redis. Node 20+ (built-in fetch). Never commits or edits anything
 * in the repo. The full runbook is docs/features/015-group-events-integration-runbook.md.
 *
 *   E2E_USER_PASSWORD=... POSTGRES_USER=... POSTGRES_PASSWORD=... node e2e/group-events/run.mjs [--only 1,3,R1]
 *
 * Required env:   E2E_USER_PASSWORD   password for the throwaway users otc-qa-<runid>-<n> (>= 8 chars)
 *                 an admin identity (realm role event-admin), either
 *                   E2E_ADMIN_USER=<existing admin username>   (same password), or
 *                   KEYCLOAK_ADMIN + KEYCLOAK_ADMIN_PASSWORD   (the harness creates otc-qa-admin-<runid>
 *                                                               through keycloak-admin.mjs)
 * Optional env:   POSTGRES_USER, POSTGRES_PASSWORD  enables the psql cross-checks (read-only SELECTs)
 *                 E2E_ACTIVITY_CONTROL  path to activity-control.sh (scenarios 10 and R3/R7 restart ONLY the
 *                                     activity-service that script started); without it they are NOT RUN
 *                 E2E_CONTENTION_USERS (default 40; R4), E2E_USERS (default 6)
 *                 E2E_RUN_ID, E2E_OUT (write the JSON report there), E2E_ACTIVITY_URL, E2E_TRAIL_URL,
 *                 E2E_KEYCLOAK_URL, E2E_REDIS_CONTAINER, E2E_POSTGRES_CONTAINER
 * Safe by design: events use fresh random ids; the harness never flushes or deletes Redis keys (it only
 * reads its own keys and pauses/unpauses the container in scenarios 9, 9b, 9c and always unpauses); it
 * writes no SQL at all (events are created and cancelled through the admin API).
 * Scenario results: PASS only when every check passed against the real backend; FAIL means the backend
 * behaved differently from docs/features/015-group-events-api-contract.md.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { TestUser } from "./keycloak.mjs";
import { ensureEventAdmin, ADMIN_ROLE } from "./keycloak-admin.mjs";
import {
  api, join, me, cancel, adminCancel, listEvents, eventDetail, myRegistrations, allPages, pollStatus, sleep, healthy,
  dbEnabled, dbSeatsTaken, dbActiveRegistrations, dbConfirmedRegistrations, dbRegistrationRows, psql, assertId,
  redis, redisSeats, redisAdmitted, docker, cfg,
} from "./helpers.mjs";

const exec = promisify(execFile);
const password = process.env.E2E_USER_PASSWORD;
if (!password) { console.error("E2E_USER_PASSWORD is required (password for the throwaway otc-qa-* users)."); process.exit(2); }
const runId = process.env.E2E_RUN_ID ?? randomBytes(3).toString("hex");
const userCount = Number(process.env.E2E_USERS ?? 6);
const contentionUsers = Number(process.env.E2E_CONTENTION_USERS ?? 40);
const only = (() => { const i = process.argv.indexOf("--only"); return i > 0 ? new Set(process.argv[i + 1].split(",")) : null; })();

const users = Array.from({ length: userCount }, (_, i) => new TestUser(`otc-qa-${runId}-${i + 1}`, password));
const extraUser = (tag) => new TestUser(`otc-qa-${runId}-${tag}`, password);
let admin = null;
const events = [];
const results = [];
let trailId = null;
const shared = {}; // state handed from R3 to R7

class Skip extends Error { constructor(status, reason) { super(reason); this.skipStatus = status; } }
const notRun = (r) => { throw new Skip("NOT RUN", r); };

const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
const H = 3_600_000, D = 24 * H;

/** Events are created by the admin identity only (create is admin-only). */
async function createEvent(scenario, { title, capacity, opens = -H, closes = 7 * D, starts = 8 * D, ends = 8 * D + 2 * H, startsAt, endsAt }) {
  const body = { trailId, title: `[otc-qa ${runId}] ${title}`, description: `Created by e2e/group-events (scenario ${scenario}).`,
    capacity, registrationOpensAt: iso(opens), registrationClosesAt: iso(closes), startsAt: startsAt ?? iso(starts), endsAt: endsAt ?? iso(ends) };
  const r = await api("POST", "/api/group-events", { token: await admin.bearer(), body });
  if (r.status !== 201) throw new Error(`event creation failed: ${r.status} ${r.text.slice(0, 200)}`);
  events.push({ id: r.body.id, title: body.title, capacity, scenario });
  return r.body;
}
const adminCancelEvent = async (id) => adminCancel(id, await admin.bearer());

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
  console.log(`\n[${status}] ${id} ${name}${error ? `  (${error})` : ""}  [${Date.now() - t0} ms]`);
  for (const c of checks) console.log(`   ${c.ok ? "ok  " : "FAIL"} ${c.label}${c.observed !== undefined ? `  -> ${typeof c.observed === "string" ? c.observed : JSON.stringify(c.observed)}` : ""}`);
  for (const n of notes) console.log(`   note ${n}`);
}

const brief = (r) => `${r.status}${r.code ? " " + r.code : ""}${r.body?.status && typeof r.body.status === "string" ? " " + r.body.status : ""} (${r.ms} ms)`;
const TERMINAL = new Set(["CONFIRMED", "NOT_REGISTERED", "FAILED"]);
/** Poll until the registration is no longer in flight (never leaves QUEUED / PENDING for good). */
const settle = (id, tok, ms = 40_000) => pollStatus(id, tok, (s) => TERMINAL.has(s), { timeoutMs: ms, everyMs: 250 });
const confirmed = (id, tok, ms = 20_000) => pollStatus(id, tok, (s) => s === "CONFIRMED", { timeoutMs: ms });

/** No leaked seat: the database, the Redis counter and the admitted set agree once nothing is in flight. */
async function consistent(t, id, capacity, label) {
  if (!dbEnabled) return;
  const seats = await dbSeatsTaken(id), active = await dbActiveRegistrations(id);
  const rs = Number(await redisSeats(id)), adm = await redisAdmitted(id);
  t.check(`${label}: db seats_taken (${seats}) === active registrations (${active})`, seats === active);
  t.check(`${label}: redis counter (${rs}) === capacity ${capacity} - seats ${seats}`, rs === capacity - seats, { seats, redisCounter: rs });
  t.check(`${label}: redis admitted set (${adm}) === seats ${seats}`, adm === seats);
}

const startsLaterThan = (a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const isSortedBy = (arr, cmp) => arr.every((x, i) => i === 0 || cmp(arr[i - 1], x) <= 0);
const SUMMARY_KEYS = ["id", "trailId", "title", "description", "capacity", "registeredCount", "startsAt", "endsAt", "registrationOpensAt", "registrationClosesAt", "status", "createdAt"];
const MINE_KEYS = ["registrationId", "eventId", "eventTitle", "eventStartsAt", "eventEndsAt", "eventStatus", "registrationStatus", "registeredAt"];
const hasExactKeys = (o, keys) => o && Object.keys(o).sort().join() === [...keys].sort().join();
const SECRET_FIELDS = /subject|owner|organi[sz]er|participant|email|userId/i;

function decodeClaims(token) { return JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()); }

async function restartActivity(mode, t) {
  const ctl = process.env.E2E_ACTIVITY_CONTROL;
  await exec(ctl, [mode]);
  const up = await healthy(90_000);
  if (t) t.check(`activity-service healthy again (${mode})`, up);
  return up;
}

// ----------------------------------------------------------------------------------------------
async function main() {
  console.log(`Group Events E2E run ${runId} against ${cfg.activity}; users ${userCount}; contention users ${contentionUsers}; psql ${dbEnabled ? "on" : "off"}`);
  if (!(await healthy(5000))) { console.error("activity-service is not healthy on " + cfg.activity); process.exit(2); }
  const trails = await (await fetch(cfg.trail + "/api/trails")).json();
  trailId = trails[0]?.id;
  if (!trailId) { console.error("no curated trail from GET /api/trails"); process.exit(2); }

  const adminName = process.env.E2E_ADMIN_USER ?? `otc-qa-admin-${runId}`;
  if (!process.env.E2E_ADMIN_USER) {
    if (!process.env.KEYCLOAK_ADMIN) { console.error("Set E2E_ADMIN_USER (an existing event-admin user) or KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD."); process.exit(2); }
    console.log("admin setup: " + ((await ensureEventAdmin(adminName, password)).join("; ") || "already present"));
  }
  admin = new TestUser(adminName, password);
  const roles = decodeClaims(await admin.bearer()).realm_access?.roles ?? [];
  if (!roles.includes(ADMIN_ROLE)) { console.error(`${adminName}'s token has no realm role ${ADMIN_ROLE}`); process.exit(2); }
  await users[0].bearer();
  console.log(`admin ${adminName} (token carries realm role ${ADMIN_ROLE}); primary user ${users[0].username} ready; trail ${trailId}`);

  // ---------------------------------------------------------------------------------- creation
  await scenario(0, "Test-data setup: admin creates events through the API (and creation validation)", async (t) => {
    const ev = await createEvent(0, { title: "setup probe", capacity: 4 });
    t.check("POST /api/group-events (admin) -> 201 with the event", ev.id && ev.capacity === 4 && ev.seatsTaken === 0 && ev.status === "OPEN", ev);
    t.check("create response carries no registration window fields (GroupEventResponse)", !("registrationOpensAt" in ev) && !("registrationClosesAt" in ev), Object.keys(ev));
    const tok = await admin.bearer();
    const past = await api("POST", "/api/group-events", { token: tok, body: { trailId, title: "x", capacity: 1, registrationOpensAt: iso(-2 * H), registrationClosesAt: iso(-H), startsAt: iso(-H / 2), endsAt: iso(H) } });
    t.check("startsAt in the past -> 400 VALIDATION_ERROR", past.status === 400 && past.code === "VALIDATION_ERROR", brief(past));
    const noTrail = await api("POST", "/api/group-events", { token: tok, body: { trailId: "00000000-0000-4000-8000-000000000000", title: "x", capacity: 1, registrationOpensAt: iso(-H), registrationClosesAt: iso(D), startsAt: iso(2 * D), endsAt: iso(3 * D) } });
    t.check("unknown trail -> 404 TRAIL_NOT_FOUND", noTrail.status === 404 && noTrail.code === "TRAIL_NOT_FOUND", brief(noTrail));
    if (dbEnabled) {
      t.check("redis seat counter loaded at creation (=== capacity 4)", (await redisSeats(ev.id)) === "4", await redisSeats(ev.id));
      const meta = await redis("HGETALL", `groupevent:${assertId(ev.id)}:meta`);
      t.check("redis admission meta loaded at creation (status OPEN, opensAt, closesAt)", /status\s+OPEN/.test(meta) && /opensAt/.test(meta) && /closesAt/.test(meta), meta.replace(/\s+/g, " "));
    }
  });

  await scenario(1, "Successful join: 202 QUEUED then CONFIRMED", async (t) => {
    const ev = await createEvent(1, { title: "join", capacity: 5 });
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("POST join -> 202 { status: QUEUED, registration: null }", j.status === 202 && j.body?.status === "QUEUED" && j.body?.registration === null, brief(j));
    const p = await confirmed(ev.id, tok);
    t.check("status reaches CONFIRMED", p.reached, `${p.reached ? "CONFIRMED" : p.last?.body?.status} after ${p.ms} ms / ${p.reads} reads (100 ms interval)`);
    const reg = p.last?.body?.registration;
    t.check("registration has id, eventId, status CONFIRMED, createdAt", reg?.id && reg.eventId === ev.id && reg.status === "CONFIRMED" && reg.createdAt, reg);
    t.check("a successful status carries no `reason`", !("reason" in (p.last?.body ?? {})), Object.keys(p.last?.body ?? {}));
    t.note(`observed latency POST 202 -> CONFIRMED: ~${p.ms} ms (poller delay is 1000 ms)`);
    await consistent(t, ev.id, 5, "after join");
  });

  await scenario(2, "Duplicate join: idempotent, seat counted once", async (t) => {
    const ev = await createEvent(2, { title: "duplicate", capacity: 5 });
    const tok = await users[0].bearer();
    const j1 = await join(ev.id, tok);
    const j2 = await join(ev.id, tok);
    t.check("first join -> 202 QUEUED", j1.status === 202 && j1.body?.status === "QUEUED", brief(j1));
    t.check("immediate second join -> no error; current state (QUEUED 202 or CONFIRMED 200)", (j2.status === 202 && j2.body?.status === "QUEUED") || (j2.status === 200 && j2.body?.status === "CONFIRMED"), brief(j2));
    const p = await confirmed(ev.id, tok);
    t.check("reaches CONFIRMED once", p.reached, `${p.ms} ms`);
    const j3 = await join(ev.id, tok);
    t.check("join after CONFIRMED -> 200 CONFIRMED with the same registration id", j3.status === 200 && j3.body?.status === "CONFIRMED" && j3.body.registration?.id === p.last.body.registration.id, brief(j3));
    await consistent(t, ev.id, 5, "after duplicates");
  });

  await scenario(3, "Concurrent requests for the last seat", async (t) => {
    if (users.length < 2) notRun("fewer than 2 throwaway users configured (E2E_USERS)");
    const ev = await createEvent(3, { title: "last seat", capacity: 1 });
    const toks = [];
    for (const u of users) toks.push(await u.bearer());
    const rs = await Promise.all(toks.map((tok) => join(ev.id, tok)));
    const accepted = rs.map((r, i) => ({ r, i })).filter((x) => x.r.status === 202);
    const full = rs.filter((r) => r.status === 409 && r.code === "FULL");
    t.check(`exactly one 202 among ${users.length} simultaneous joins`, accepted.length === 1, rs.map(brief));
    t.check(`the other ${users.length - 1} get 409 FULL`, full.length === users.length - 1, `${full.length} x 409 FULL`);
    if (accepted.length === 1) {
      const p = await confirmed(ev.id, toks[accepted[0].i]);
      t.check("the admitted user reaches CONFIRMED", p.reached, `${p.ms} ms`);
    }
    const others = [];
    for (let i = 0; i < users.length; i++) if (!accepted.some((a) => a.i === i)) others.push((await me(ev.id, toks[i])).body?.status);
    t.check("every rejected user reads NOT_REGISTERED", others.every((s) => s === "NOT_REGISTERED"), others);
    await consistent(t, ev.id, 1, "after the race");
  });

  await scenario(4, "Full event: 409 FULL", async (t) => {
    if (users.length < 2) notRun("fewer than 2 throwaway users configured");
    const ev = await createEvent(4, { title: "full", capacity: 1 });
    const a = await users[0].bearer(), b = await users[1].bearer();
    await join(ev.id, a);
    await confirmed(ev.id, a);
    const j = await join(ev.id, b);
    t.check("second user join -> 409 FULL", j.status === 409 && j.code === "FULL", brief(j));
    t.check("problem+json shape (title/status/detail/instance)", j.body?.status === 409 && typeof j.body?.detail === "string" && typeof j.body?.instance === "string", Object.keys(j.body ?? {}));
    t.check("rejected user status NOT_REGISTERED", (await me(ev.id, b)).body?.status === "NOT_REGISTERED");
    const again = await join(ev.id, a);
    t.check("the registered user joining again -> 200 CONFIRMED (not FULL)", again.status === 200 && again.body?.status === "CONFIRMED", brief(again));
    const d = await eventDetail(ev.id, a);
    t.check("detail of a full event is still 200 with registeredCount === capacity", d.status === 200 && d.body?.registeredCount === 1 && d.body?.capacity === 1, brief(d));
    await consistent(t, ev.id, 1, "full event");
  });

  await scenario(5, "Cancelled event (admin cancel, no SQL): join refused 409 CANCELLED at admission", async (t) => {
    const ev = await createEvent(5, { title: "cancelled event", capacity: 3 });
    const c = await adminCancelEvent(ev.id);
    t.check("admin POST .../cancel -> 204", c.status === 204, brief(c));
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("join -> 409 CANCELLED", j.status === 409 && j.code === "CANCELLED", brief(j));
    t.check("problem+json shape", typeof j.body?.detail === "string" && typeof j.body?.title === "string" && j.body?.status === 409, Object.keys(j.body ?? {}));
    t.check("status NOT_REGISTERED (nothing queued)", (await me(ev.id, tok)).body?.status === "NOT_REGISTERED");
    t.check("event detail status CANCELLED", (await eventDetail(ev.id, tok)).body?.status === "CANCELLED");
    if (dbEnabled) {
      t.check("redis seat counter untouched (=== 3), admitted set empty, db seats 0", (await redisSeats(ev.id)) === "3" && (await redisAdmitted(ev.id)) === 0 && (await dbSeatsTaken(ev.id)) === 0, { seats: await redisSeats(ev.id), admitted: await redisAdmitted(ev.id) });
      t.check("redis meta status CANCELLED", /status\s+CANCELLED/.test(await redis("HGETALL", `groupevent:${assertId(ev.id)}:meta`)));
    }
  });

  await scenario(6, "Closed registration window and not-yet-open event: 409 CLOSED / NOT_OPEN at admission", async (t) => {
    const ev = await createEvent(6, { title: "closed window", capacity: 3, opens: -2 * H, closes: 4000, starts: H, ends: 2 * H });
    await sleep(6000);
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    t.check("window closed 2 s ago -> join 409 CLOSED", j.status === 409 && j.code === "CLOSED", brief(j));
    t.check("status NOT_REGISTERED, redis counter === 3, admitted 0", (await me(ev.id, tok)).body?.status === "NOT_REGISTERED" && (!dbEnabled || ((await redisSeats(ev.id)) === "3" && (await redisAdmitted(ev.id)) === 0)));
    const ev2 = await createEvent(6, { title: "not open yet", capacity: 3, opens: H, closes: 2 * H, starts: 3 * H, ends: 4 * H });
    const j2 = await join(ev2.id, tok);
    t.check("registration opens in 1 h -> join 409 NOT_OPEN", j2.status === 409 && j2.code === "NOT_OPEN", brief(j2));
    t.check("status NOT_REGISTERED, redis counter === 3, admitted 0", (await me(ev2.id, tok)).body?.status === "NOT_REGISTERED" && (!dbEnabled || ((await redisSeats(ev2.id)) === "3" && (await redisAdmitted(ev2.id)) === 0)));
    const d = await eventDetail(ev.id, tok);
    t.check("a closed-window event is still readable (200) and OPEN with its window fields", d.status === 200 && d.body?.status === "OPEN" && d.body?.registrationClosesAt, brief(d));
  });

  await scenario(7, "Status recovery without polling; repeated reads consistent", async (t) => {
    const ev = await createEvent(7, { title: "recovery", capacity: 5 });
    const tok = await users[0].bearer();
    const j = await join(ev.id, tok);
    const first = await me(ev.id, tok);
    t.check("join 202, then an immediate status read returns QUEUED or CONFIRMED", j.status === 202 && ["QUEUED", "CONFIRMED"].includes(first.body?.status), `${brief(j)} then ${brief(first)}`);
    const seq = [first.body.status];
    for (let i = 0; i < 6; i++) { await sleep(300); seq.push((await me(ev.id, tok)).body?.status); }
    const firstConfirmed = seq.indexOf("CONFIRMED");
    t.check("sequence is monotonic (never leaves CONFIRMED once reached)", firstConfirmed === -1 || seq.slice(firstConfirmed).every((s) => s === "CONFIRMED"), seq);
    const p = await confirmed(ev.id, tok);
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
    const ev = await createEvent(8, { title: "cancel", capacity: 2 });
    const a = await users[0].bearer(), b = await users[1].bearer();
    await join(ev.id, a);
    await confirmed(ev.id, a);
    const d1 = await cancel(ev.id, a);
    t.check("DELETE confirmed registration -> 204", d1.status === 204, brief(d1));
    const s = await me(ev.id, a);
    t.check("status then NOT_REGISTERED with registration null", s.status === 200 && s.body?.status === "NOT_REGISTERED" && s.body?.registration === null, brief(s));
    const d2 = await cancel(ev.id, a);
    t.check("second DELETE still 204", d2.status === 204, brief(d2));
    const d3 = await cancel(ev.id, b);
    t.check("DELETE with nothing to cancel (never joined) -> 204", d3.status === 204, brief(d3));
    await consistent(t, ev.id, 2, "after cancel");
    const rj = await join(ev.id, a);
    t.check("re-join after cancel -> 202 QUEUED", rj.status === 202 && rj.body?.status === "QUEUED", brief(rj));
    const p = await confirmed(ev.id, a);
    t.check("re-join reaches CONFIRMED", p.reached, `${p.ms} ms`);
    await consistent(t, ev.id, 2, "after re-join");
  });

  await scenario(11, "Error handling: unknown event, malformed id, no / bad token", async (t) => {
    const tok = await users[0].bearer();
    const unknown = "00000000-0000-4000-8000-0000000000ee";
    const j = await join(unknown, tok), s = await me(unknown, tok), c = await cancel(unknown, tok);
    t.check("join unknown event -> 404 EVENT_NOT_FOUND", j.status === 404 && j.code === "EVENT_NOT_FOUND", brief(j));
    t.check("status unknown event -> 404 EVENT_NOT_FOUND", s.status === 404 && s.code === "EVENT_NOT_FOUND", brief(s));
    t.check("cancel (registration) unknown event -> 404 EVENT_NOT_FOUND", c.status === 404 && c.code === "EVENT_NOT_FOUND", brief(c));
    const bad = await Promise.all([join("not-a-uuid", tok), me("not-a-uuid", tok), cancel("not-a-uuid", tok)]);
    t.check("malformed id -> 400 on join/status/cancel (Spring default, no code)", bad.every((r) => r.status === 400 && r.code === null), bad.map(brief));
    const ev = events[0].id;
    const noTok = await Promise.all([join(ev, undefined), me(ev, undefined), cancel(ev, undefined)]);
    t.check("no token -> 401 on join/status/cancel", noTok.every((r) => r.status === 401), noTok.map(brief));
    const badTok = await Promise.all([join(ev, "garbage"), me(ev, "garbage")]);
    t.check("invalid token -> 401", badTok.every((r) => r.status === 401), badTok.map(brief));
  });

  // ---------------------------------------------------------------------------------- read APIs
  await scenario("R1", "Read APIs: list / detail / my registrations (paging, scope, status, 400s, 404, isolation)", async (t) => {
    const [ua, ub, uc] = [extraUser("r1a"), extraUser("r1b"), extraUser("r1c")];
    const [ta, tb, tc] = [await ua.bearer(), await ub.bearer(), await uc.bearer()];
    // P: a short event that is already over when the checks run (A is registered on it).
    const P = await createEvent("R1", { title: "R1 past", capacity: 3, opens: -H, closes: 4500, starts: 5000, ends: 8000 });
    const tP = Date.now();
    await join(P.id, ta);
    const pc = await confirmed(P.id, ta, 4000);
    t.check("A is CONFIRMED on the short event before its window closes", pc.reached, `${pc.ms} ms`);
    // two events with identical start (id is the tie-break), one filled to capacity, one cancelled
    const startsAt = iso(9 * D), endsAt = iso(9 * D + 2 * H);
    const X1 = await createEvent("R1", { title: "R1 upcoming tie 1", capacity: 5, startsAt, endsAt });
    const X2 = await createEvent("R1", { title: "R1 upcoming tie 2", capacity: 5, startsAt, endsAt });
    const F = await createEvent("R1", { title: "R1 full", capacity: 1 });
    const C = await createEvent("R1", { title: "R1 cancelled", capacity: 4 });
    await join(X1.id, ta); await join(X1.id, tb); await join(F.id, tb);
    await Promise.all([confirmed(X1.id, ta), confirmed(X1.id, tb), confirmed(F.id, tb)]);
    t.check("admin cancel of the 'cancelled' event -> 204", (await adminCancelEvent(C.id)).status === 204);

    // --- list: shape, paging
    const l0 = await listEvents("", ta);
    t.check("GET /api/group-events -> 200 page shape (items, page 0, size 20, totalItems, totalPages)", l0.status === 200 && Array.isArray(l0.body?.items) && l0.body.page === 0 && l0.body.size === 20 && Number.isInteger(l0.body.totalItems) && Number.isInteger(l0.body.totalPages), { page: l0.body?.page, size: l0.body?.size, totalItems: l0.body?.totalItems, totalPages: l0.body?.totalPages, items: l0.body?.items?.length });
    t.check("every summary has exactly the contract fields and no identity field", l0.body.items.every((e) => hasExactKeys(e, SUMMARY_KEYS)) && !SECRET_FIELDS.test(Object.keys(l0.body.items[0] ?? {}).join(",")), Object.keys(l0.body.items[0] ?? {}));
    t.check("totalPages === ceil(totalItems / size)", l0.body.totalPages === Math.ceil(l0.body.totalItems / 20));
    const s2 = await listEvents("size=2&page=0", ta), s2b = await listEvents("size=2&page=1", ta), s4 = await listEvents("size=4&page=0", ta);
    t.check("size=2: 2 items on page 0 and page 1, no overlap, and they concatenate to the first 4 of size=4", s2.body.items.length === 2 && s2b.body.items.length === 2 && JSON.stringify([...s2.body.items, ...s2b.body.items].map((e) => e.id)) === JSON.stringify(s4.body.items.map((e) => e.id)), { totalItems: s2.body.totalItems, totalPages: s2.body.totalPages });
    const last = await listEvents(`size=2&page=${s2.body.totalPages - 1}`, ta), beyond = await listEvents(`size=2&page=${s2.body.totalPages}`, ta);
    t.check("last page has 1 or 2 items; a page beyond the end is 200 with no items", last.body.items.length >= 1 && last.body.items.length <= 2 && beyond.status === 200 && beyond.body.items.length === 0, { last: last.body.items.length, beyond: beyond.body.items.length });
    t.check("size=50 accepted, size=50 returns at most 50", (await listEvents("size=50", ta)).body.items.length <= 50);

    // --- scope + order across every page
    const up = await allPages((p) => listEvents(`scope=upcoming&size=50&page=${p}`, ta));
    const all = await allPages((p) => listEvents(`scope=all&size=50&page=${p}`, ta));
    const idsOf = (a) => new Set(a.items.map((e) => e.id));
    t.check("upcoming: contains X1, X2, F, C (cancelled events stay listed), order startsAt ASC then id ASC", [X1, X2, F, C].every((e) => idsOf(up).has(e.id)) && isSortedBy(up.items, startsLaterThan) && !up.error && !up.truncated, { totalItems: up.totalItems, read: up.items.length });
    const x1i = up.items.findIndex((e) => e.id === X1.id), x2i = up.items.findIndex((e) => e.id === X2.id);
    t.check("tie on startsAt is broken by id ASC", (X1.id < X2.id) === (x1i < x2i), { x1: X1.id.slice(0, 8), x2: X2.id.slice(0, 8), x1i, x2i });
    const wait = 8000 + 1500 - (Date.now() - tP);
    if (wait > 0) await sleep(wait);
    const past = await allPages((p) => listEvents(`scope=past&size=50&page=${p}`, ta));
    const up2 = await allPages((p) => listEvents(`scope=upcoming&size=50&page=${p}`, ta));
    const all2 = await allPages((p) => listEvents(`scope=all&size=50&page=${p}`, ta));
    t.check("past: contains the finished short event, order startsAt DESC then id ASC, not in upcoming", idsOf(past).has(P.id) && !idsOf(up2).has(P.id) && past.items.every((e) => Date.parse(e.endsAt) < Date.now()) && past.items.every((e, i) => i === 0 || Date.parse(past.items[i - 1].startsAt) >= Date.parse(e.startsAt)), { past: past.items.length, upcoming: up2.items.length });
    t.check("all === upcoming + past (no event lost or duplicated)", all2.items.length === up2.items.length + past.items.length && idsOf(all2).has(P.id) && idsOf(all2).has(X1.id), { all: all2.items.length, up: up2.items.length, past: past.items.length });
    // --- status filter
    const stC = await allPages((p) => listEvents(`scope=all&status=CANCELLED&size=50&page=${p}`, ta));
    const stO = await allPages((p) => listEvents(`scope=all&status=OPEN&size=50&page=${p}`, ta));
    const stD = await listEvents("scope=all&status=COMPLETED&size=50", ta);
    t.check("status=CANCELLED: only CANCELLED, includes C, excludes X1", stC.items.every((e) => e.status === "CANCELLED") && idsOf(stC).has(C.id) && !idsOf(stC).has(X1.id), { count: stC.items.length });
    t.check("status=OPEN: only OPEN, includes X1, excludes C", stO.items.every((e) => e.status === "OPEN") && idsOf(stO).has(X1.id) && !idsOf(stO).has(C.id), { count: stO.items.length });
    t.check("status=COMPLETED: 200, every item COMPLETED (none can be produced through the API)", stD.status === 200 && stD.body.items.every((e) => e.status === "COMPLETED"), { count: stD.body.items.length });
    // --- validation
    const bad = {};
    for (const q of ["page=-1", "size=0", "size=51", "size=abc", "page=x", "scope=UPCOMING", "scope=foo", "scope=", "status=open", "status=BOGUS", "size=1.5"]) bad[q] = await listEvents(q, ta);
    t.check("invalid page / size / scope / status -> 400 VALIDATION_ERROR with errors[]", Object.values(bad).every((r) => r.status === 400 && r.code === "VALIDATION_ERROR" && Array.isArray(r.body.errors) && r.body.errors.length >= 1), Object.fromEntries(Object.entries(bad).map(([k, r]) => [k, r.status])));
    const multi = await listEvents("page=-1&size=99&scope=zzz&status=zzz", ta);
    t.check("several invalid parameters are all reported at once (errors[] >= 4), nothing clamped", multi.status === 400 && multi.body?.errors?.length >= 4, { errors: multi.body?.errors?.map((e) => e.field) });
    // --- detail
    const dX1 = await eventDetail(X1.id, tb), dF = await eventDetail(F.id, tb), dC = await eventDetail(C.id, tb), dP = await eventDetail(P.id, tb);
    t.check("detail: 200 with exactly the summary fields; open event registeredCount 2 (A and B)", dX1.status === 200 && hasExactKeys(dX1.body, SUMMARY_KEYS) && dX1.body.registeredCount === 2 && dX1.body.status === "OPEN", { status: dX1.status, registeredCount: dX1.body?.registeredCount });
    t.check("detail of a full event is 200 (registeredCount === capacity 1)", dF.status === 200 && dF.body?.registeredCount === 1 && dF.body?.capacity === 1);
    t.check("detail of a cancelled event is 200 status CANCELLED; of a past event is 200", dC.status === 200 && dC.body?.status === "CANCELLED" && dP.status === 200, { cancelled: dC.body?.status, past: dP.status });
    t.check("detail equals the list summary of the same event", JSON.stringify(dX1.body) === JSON.stringify(up2.items.find((e) => e.id === X1.id)));
    const miss = await eventDetail("00000000-0000-4000-8000-0000000000ee", tb), badId = await eventDetail("not-a-uuid", tb);
    t.check("unknown id -> 404 EVENT_NOT_FOUND; malformed id -> 400 without code", miss.status === 404 && miss.code === "EVENT_NOT_FOUND" && badId.status === 400 && badId.code === null, [brief(miss), brief(badId)]);
    const noAuth = await Promise.all([listEvents("", undefined), eventDetail(X1.id, undefined), myRegistrations("", undefined), listEvents("", "garbage")]);
    t.check("no / invalid token -> 401 on list, detail, mine", noAuth.every((r) => r.status === 401), noAuth.map((r) => r.status));
    // --- my registrations
    const mA = await myRegistrations("scope=all", ta), mB = await myRegistrations("scope=all", tb), mC = await myRegistrations("scope=all", tc);
    t.check("GET /registrations/me is the read endpoint (not shadowed by {eventId}): 200 page shape", mA.status === 200 && Array.isArray(mA.body?.items) && mA.body.page === 0 && mA.body.size === 20, brief(mA));
    t.check("A: exactly her 2 registrations (X1, P), fields exact, none of B's", mA.body.totalItems === 2 && mA.body.items.every((r) => hasExactKeys(r, MINE_KEYS)) && new Set(mA.body.items.map((r) => r.eventId)).size === 2 && mA.body.items.some((r) => r.eventId === X1.id) && mA.body.items.some((r) => r.eventId === P.id) && !mA.body.items.some((r) => r.eventId === F.id), mA.body.items.map((r) => `${r.eventTitle.slice(-14)}:${r.registrationStatus}/${r.eventStatus}`));
    t.check("B: exactly his 2 registrations (X1, F), not A's past registration", mB.body.totalItems === 2 && mB.body.items.some((r) => r.eventId === F.id) && mB.body.items.some((r) => r.eventId === X1.id) && !mB.body.items.some((r) => r.eventId === P.id));
    t.check("no registration id is shared between A and B", !mA.body.items.some((r) => mB.body.items.some((q) => q.registrationId === r.registrationId)));
    t.check("C (never joined): 200 with no items, totalItems 0, totalPages 0", mC.status === 200 && mC.body.items.length === 0 && mC.body.totalItems === 0, { totalPages: mC.body?.totalPages });
    const statusA = (await me(X1.id, ta)).body.registration.id;
    t.check("A's X1 row id equals the id the status endpoint reports", mA.body.items.find((r) => r.eventId === X1.id)?.registrationId === statusA);
    t.check("my registrations contain no identity field", mA.body.items.every((r) => !SECRET_FIELDS.test(Object.keys(r).join(","))));
    const spoof = await myRegistrations(`scope=all&subject=${encodeURIComponent("anything")}&userId=1`, tc);
    t.check("a `subject` / `userId` parameter is ignored (C still sees nothing)", spoof.status === 200 && spoof.body.items.length === 0);
    const mAup = await myRegistrations("scope=upcoming", ta), mApast = await myRegistrations("scope=past", ta);
    t.check("scope=upcoming -> only X1; scope=past -> only the finished short event P", mAup.body.items.length === 1 && mAup.body.items[0].eventId === X1.id && mApast.body.items.length === 1 && mApast.body.items[0].eventId === P.id, { up: mAup.body.items.length, past: mApast.body.items.length });
    const mBup = await myRegistrations("scope=upcoming", tb);
    t.check("B upcoming ordered by event start (X1 at +9d after F at +8d)", mBup.body.items.length === 2 && Date.parse(mBup.body.items[0].eventStartsAt) <= Date.parse(mBup.body.items[1].eventStartsAt) && mBup.body.items[0].eventId === F.id, mBup.body.items.map((r) => r.eventStartsAt));
    const m1a = await myRegistrations("scope=all&size=1&page=0", ta), m1b = await myRegistrations("scope=all&size=1&page=1", ta);
    t.check("mine paging size=1: 2 pages, distinct rows", m1a.body.totalPages === 2 && m1a.body.items.length === 1 && m1b.body.items.length === 1 && m1a.body.items[0].registrationId !== m1b.body.items[0].registrationId);
    const badMine = await Promise.all(["page=-1", "size=0", "size=51", "scope=foo", "size=abc"].map((q) => myRegistrations(q, ta)));
    t.check("mine: invalid page / size / scope -> 400 VALIDATION_ERROR", badMine.every((r) => r.status === 400 && r.code === "VALIDATION_ERROR"), badMine.map((r) => r.status));
    const regOfNone = await me(C.id, tc);
    t.check("status endpoint of a cancelled event for a user with no registration: 200 NOT_REGISTERED", regOfNone.status === 200 && regOfNone.body?.status === "NOT_REGISTERED", brief(regOfNone));
  });

  // ---------------------------------------------------------------------------------- admin matrix
  await scenario("R2", "Admin authorization matrix: create / cancel", async (t) => {
    const tokU = await users[0].bearer(), tokA = await admin.bearer();
    const body = { trailId, title: `[otc-qa ${runId}] R2 authz`, description: "x", capacity: 2, registrationOpensAt: iso(-H), registrationClosesAt: iso(D), startsAt: iso(2 * D), endsAt: iso(2 * D + H) };
    const none = await api("POST", "/api/group-events", { body });
    t.check("create without token -> 401", none.status === 401, brief(none));
    const badTok = await api("POST", "/api/group-events", { token: "garbage", body });
    t.check("create with an invalid token -> 401", badTok.status === 401, brief(badTok));
    const forb = await api("POST", "/api/group-events", { token: tokU, body });
    t.check("create as a normal user -> 403 FORBIDDEN (ProblemDetail)", forb.status === 403 && forb.code === "FORBIDDEN" && forb.body?.status === 403, brief(forb));
    t.check("the 403 is generic: it names neither the role nor anything about the caller", !/event-admin|realm|role|subject/i.test(forb.text), forb.text.slice(0, 200));
    const created = await api("POST", "/api/group-events", { token: tokA, body });
    t.check("create as admin -> 201", created.status === 201 && created.body?.id, brief(created));
    const ev = created.body;
    events.push({ id: ev.id, title: body.title, capacity: 2, scenario: "R2" });
    const invalidAsUser = await api("POST", "/api/group-events", { token: tokU, body: { title: "" } });
    t.check("an invalid body from a normal user is still 403 (authorization runs first)", invalidAsUser.status === 403, brief(invalidAsUser));
    const cNone = await api("POST", `/api/group-events/${ev.id}/cancel`, {});
    const cUser = await api("POST", `/api/group-events/${ev.id}/cancel`, { token: tokU });
    const cUserMissing = await api("POST", "/api/group-events/00000000-0000-4000-8000-0000000000ee/cancel", { token: tokU });
    t.check("cancel without token -> 401", cNone.status === 401, brief(cNone));
    t.check("cancel as a normal user -> 403 FORBIDDEN, for an existing and for an unknown id (no id probing)", cUser.status === 403 && cUser.code === "FORBIDDEN" && cUserMissing.status === 403, [brief(cUser), brief(cUserMissing)]);
    t.check("the forbidden cancel changed nothing (event still OPEN)", (await eventDetail(ev.id, tokU)).body?.status === "OPEN");
    const cAdmin = await adminCancel(ev.id, tokA);
    t.check("cancel as admin -> 204 with an empty body", cAdmin.status === 204 && cAdmin.text === "", brief(cAdmin));
    t.check("event is now CANCELLED", (await eventDetail(ev.id, tokU)).body?.status === "CANCELLED");
    const cAgain = await adminCancel(ev.id, tokA);
    t.check("cancel again is idempotent -> 204", cAgain.status === 204, brief(cAgain));
    const cMissing = await adminCancel("00000000-0000-4000-8000-0000000000ee", tokA);
    t.check("admin cancel of an unknown event -> 404 EVENT_NOT_FOUND", cMissing.status === 404 && cMissing.code === "EVENT_NOT_FOUND", brief(cMissing));
    const cMal = await adminCancel("not-a-uuid", tokA);
    t.check("admin cancel with a malformed id -> 400 without code", cMal.status === 400 && cMal.code === null, brief(cMal));
    const jr = await join(ev.id, tokU);
    t.check("after the admin cancel a join is 409 CANCELLED", jr.status === 409 && jr.code === "CANCELLED", brief(jr));
    t.check("the admin's own token is not special for joins/reads (admin can read the list)", (await listEvents("size=1", tokA)).status === 200);
    const delUser = await api("DELETE", `/api/group-events/${ev.id}`, { token: tokA });
    t.check("there is no delete / edit endpoint (DELETE /api/group-events/{id} is not 2xx)", delUser.status >= 400, brief(delUser));
  });

  // ---------------------------------------------------------------------------------- contention
  await scenario("R4", `Concurrency: last seat (capacity 1, ${userCount} users) and high contention (capacity 10, ${contentionUsers} users, two waves)`, async (t) => {
    // a) last seat again, fresh event
    const last = await createEvent("R4", { title: "R4 last seat", capacity: 1 });
    const toks6 = [];
    for (const u of users) toks6.push(await u.bearer());
    const rs6 = await Promise.all(toks6.map((tok) => join(last.id, tok)));
    const acc6 = rs6.filter((r) => r.status === 202).length, full6 = rs6.filter((r) => r.status === 409 && r.code === "FULL").length;
    t.check(`capacity 1, ${users.length} users: exactly 1 x 202 and ${users.length - 1} x 409 FULL`, acc6 === 1 && full6 === users.length - 1, { accepted: acc6, full: full6, others: rs6.filter((r) => ![202, 409].includes(r.status)).map(brief) });
    const winner = rs6.findIndex((r) => r.status === 202);
    if (winner >= 0) t.check("the winner reaches CONFIRMED", (await confirmed(last.id, toks6[winner])).reached);
    await consistent(t, last.id, 1, "last seat");

    // b) high contention
    const T0 = Date.now();
    const pool = Array.from({ length: contentionUsers }, (_, i) => extraUser(`c${i}`));
    const toks = (await Promise.all(pool.map((u) => u.bearer()))).map((x) => x);
    t.note(`created / signed in ${pool.length} throwaway users in ${Date.now() - T0} ms`);
    const CAP = 10;
    const ev = await createEvent("R4", { title: "R4 high contention", capacity: CAP });
    const t1 = Date.now();
    const rs = await Promise.all(toks.map((tok) => join(ev.id, tok)));
    const wave1 = Date.now() - t1;
    const acc = rs.map((r, i) => ({ r, i })).filter((x) => x.r.status === 202);
    const full = rs.filter((r) => r.status === 409 && r.code === "FULL");
    t.check(`${pool.length} simultaneous joins on capacity ${CAP}: exactly ${CAP} x 202`, acc.length === CAP, { accepted: acc.length, full: full.length, other: rs.filter((r) => ![202, 409].includes(r.status)).map(brief) });
    t.check(`the other ${pool.length - CAP} are 409 FULL`, full.length === pool.length - CAP);
    t.note(`wave 1: ${pool.length} joins completed in ${wave1} ms; slowest single request ${Math.max(...rs.map((r) => r.ms))} ms`);
    const settled = await Promise.all(acc.map((x) => confirmed(ev.id, toks[x.i], 30_000)));
    t.check(`all ${CAP} admitted users reach CONFIRMED`, settled.every((s) => s.reached), `slowest ${Math.max(...settled.map((s) => s.ms))} ms`);
    const losers = toks.map((tok, i) => ({ tok, i })).filter((x) => !acc.some((a) => a.i === x.i));
    const loserStates = await Promise.all(losers.map((l) => me(ev.id, l.tok)));
    t.check("every loser reads NOT_REGISTERED", loserStates.every((r) => r.body?.status === "NOT_REGISTERED"), [...new Set(loserStates.map((r) => r.body?.status))]);
    if (dbEnabled) {
      t.check(`db: exactly ${CAP} CONFIRMED rows, no participant twice`, (await dbConfirmedRegistrations(ev.id)) === CAP && (await psql(`select count(*) from (select participant_subject from event_registrations where event_id='${assertId(ev.id)}' and status in ('CONFIRMED','PENDING') group by 1 having count(*)>1) x`)) === "0", await dbConfirmedRegistrations(ev.id));
    }
    await consistent(t, ev.id, CAP, "wave 1");
    t.check(`API: detail registeredCount === ${CAP}`, (await eventDetail(ev.id, toks[0])).body?.registeredCount === CAP);
    // wave 2: 5 confirmed users cancel at once, then every loser joins at once: exactly 5 seats are re-won
    const leavers = acc.slice(0, 5);
    const ds = await Promise.all(leavers.map((x) => cancel(ev.id, toks[x.i])));
    t.check("5 concurrent cancels -> all 204", ds.every((d) => d.status === 204), ds.map((d) => d.status));
    await consistent(t, ev.id, CAP, "after 5 cancels");
    const t2 = Date.now();
    const rs2 = await Promise.all(losers.map((l) => join(ev.id, l.tok)));
    const acc2 = rs2.map((r, i) => ({ r, i })).filter((x) => x.r.status === 202);
    t.check(`${losers.length} losers join at once: exactly 5 x 202 and ${losers.length - 5} x 409 FULL`, acc2.length === 5 && rs2.filter((r) => r.status === 409 && r.code === "FULL").length === losers.length - 5, { accepted: acc2.length, wave2Ms: Date.now() - t2 });
    const s2 = await Promise.all(acc2.map((x) => confirmed(ev.id, losers[x.i].tok, 30_000)));
    t.check("the 5 new winners reach CONFIRMED", s2.every((s) => s.reached));
    t.check(`db: CONFIRMED rows are again exactly ${CAP}`, !dbEnabled || (await dbConfirmedRegistrations(ev.id)) === CAP, dbEnabled ? await dbConfirmedRegistrations(ev.id) : "psql off");
    await consistent(t, ev.id, CAP, "wave 2");
    const summary = {}; for (const r of await dbRegistrationRows(ev.id)) summary[r] = (summary[r] ?? 0) + 1;
    t.note(`db row statuses: ${JSON.stringify(summary)}`);
  });

  await scenario("R5", "Duplicate / idempotent join, concurrent duplicate cancel, cancel-then-rejoin", async (t) => {
    const ev = await createEvent("R5", { title: "R5 idempotency", capacity: 3 });
    const u = extraUser("r5"), tok = await u.bearer();
    const rs = await Promise.all(Array.from({ length: 10 }, () => join(ev.id, tok)));
    t.check("10 simultaneous joins by one user: all 202 QUEUED or 200 CONFIRMED, none an error", rs.every((r) => (r.status === 202 && r.body?.status === "QUEUED") || (r.status === 200 && r.body?.status === "CONFIRMED")), rs.map((r) => r.status));
    const p = await confirmed(ev.id, tok);
    t.check("reaches CONFIRMED", p.reached, `${p.ms} ms`);
    await consistent(t, ev.id, 3, "after 10 duplicate joins");
    if (dbEnabled) t.check("exactly one registration row", (await dbRegistrationRows(ev.id)).length === 1, await dbRegistrationRows(ev.id));
    const firstId = p.last.body.registration.id;
    const ds = await Promise.all([cancel(ev.id, tok), cancel(ev.id, tok), cancel(ev.id, tok)]);
    t.check("3 simultaneous cancels -> all 204", ds.every((d) => d.status === 204), ds.map((d) => d.status));
    const after = await me(ev.id, tok);
    t.check("status NOT_REGISTERED with registration null", after.body?.status === "NOT_REGISTERED" && after.body?.registration === null, brief(after));
    await consistent(t, ev.id, 3, "after 3 concurrent cancels (seat released exactly once)");
    const rj = await join(ev.id, tok);
    t.check("rejoin after cancel -> 202 QUEUED", rj.status === 202 && rj.body?.status === "QUEUED", brief(rj));
    const p2 = await confirmed(ev.id, tok);
    t.check("rejoin reaches CONFIRMED with a NEW registration id", p2.reached && p2.last.body.registration.id !== firstId, { first: firstId.slice(0, 8), second: p2.last.body?.registration?.id?.slice(0, 8) });
    await consistent(t, ev.id, 3, "after rejoin");
    const mine = await allPages((pg) => myRegistrations(`scope=all&size=50&page=${pg}`, tok));
    const rows = mine.items.filter((r) => r.eventId === ev.id);
    t.check("my registrations lists both rows, newest first: CONFIRMED then CANCELLED", rows.length === 2 && rows[0].registrationStatus === "CONFIRMED" && rows[1].registrationStatus === "CANCELLED", rows.map((r) => r.registrationStatus));
    const dup = await join(ev.id, tok);
    t.check("a join after the rejoin is the idempotent 200 CONFIRMED", dup.status === 200 && dup.body?.status === "CONFIRMED" && dup.body.registration.id === p2.last.body.registration.id, brief(dup));
    const dd = await eventDetail(ev.id, tok);
    t.check("detail registeredCount === 1", dd.body?.registeredCount === 1, dd.body?.registeredCount);
  });

  await scenario("R6", "Cancel a confirmed registration -> NOT_REGISTERED; counts and my registrations reflect it; admin-cancelled event keeps registrations", async (t) => {
    const ev = await createEvent("R6", { title: "R6 cancel", capacity: 3 });
    const [ua, ub] = [extraUser("r6a"), extraUser("r6b")];
    const [ta, tb] = [await ua.bearer(), await ub.bearer()];
    await Promise.all([join(ev.id, ta), join(ev.id, tb)]);
    await Promise.all([confirmed(ev.id, ta), confirmed(ev.id, tb)]);
    t.check("after two joins: detail registeredCount 2", (await eventDetail(ev.id, ta)).body?.registeredCount === 2);
    const inList = async () => (await allPages((p) => listEvents(`scope=upcoming&size=50&page=${p}`, ta))).items.find((e) => e.id === ev.id);
    t.check("list item registeredCount 2", (await inList())?.registeredCount === 2);
    const d = await cancel(ev.id, ta);
    t.check("A cancels -> 204, then status NOT_REGISTERED", d.status === 204 && (await me(ev.id, ta)).body?.status === "NOT_REGISTERED", brief(d));
    t.check("detail registeredCount 1; list item registeredCount 1", (await eventDetail(ev.id, ta)).body?.registeredCount === 1 && (await inList())?.registeredCount === 1);
    const mA = await myRegistrations("scope=all", ta), mB = await myRegistrations("scope=all", tb);
    t.check("A's mine: the row is listed as CANCELLED (no CONFIRMED row); B's mine: CONFIRMED", mA.body.items.length === 1 && mA.body.items[0].registrationStatus === "CANCELLED" && mB.body.items.length === 1 && mB.body.items[0].registrationStatus === "CONFIRMED", [mA.body.items.map((r) => r.registrationStatus), mB.body.items.map((r) => r.registrationStatus)]);
    await consistent(t, ev.id, 3, "after A cancelled");
    // admin cancels the event: B's registration is untouched by design
    t.check("admin cancels the event -> 204", (await adminCancelEvent(ev.id)).status === 204);
    const mB2 = await myRegistrations("scope=all", tb), sB = await me(ev.id, tb);
    t.check("B's mine: eventStatus CANCELLED next to registrationStatus CONFIRMED; status still CONFIRMED", mB2.body.items[0]?.eventStatus === "CANCELLED" && mB2.body.items[0]?.registrationStatus === "CONFIRMED" && sB.body?.status === "CONFIRMED", [mB2.body.items[0]?.eventStatus, mB2.body.items[0]?.registrationStatus, sB.body?.status]);
    const jB = await join(ev.id, tb), jA = await join(ev.id, ta);
    t.check("B joins again -> idempotent 200 CONFIRMED (not 409); A (not registered) -> 409 CANCELLED", jB.status === 200 && jB.body?.status === "CONFIRMED" && jA.status === 409 && jA.code === "CANCELLED", [brief(jB), brief(jA)]);
    await consistent(t, ev.id, 3, "event cancelled, B still registered");
    const dB = await cancel(ev.id, tb);
    t.check("B withdraws from the cancelled event -> 204, NOT_REGISTERED, seat returned", dB.status === 204 && (await me(ev.id, tb)).body?.status === "NOT_REGISTERED" && (await eventDetail(ev.id, tb)).body?.registeredCount === 0, brief(dB));
    await consistent(t, ev.id, 3, "after B withdrew");
  });

  // ---------------------------------------------------------------------------------- Redis outage
  // pause / unpause only (never flush or delete)
  const unpause = async () => { try { await docker("unpause", cfg.redisContainer); } catch { /* already running */ } };
  const onSignal = async () => { await unpause(); process.exit(130); };
  process.on("SIGINT", onSignal); process.on("SIGTERM", onSignal);

  await scenario(9, "503 handling while Redis is paused (outcome, Retry-After) and recovery of the 503 user", async (t) => {
    const ev = await createEvent(9, { title: "redis outage", capacity: 5 });
    const a = await users[0].bearer(), b = await (users[1] ?? users[0]).bearer();
    await join(ev.id, a);
    await confirmed(ev.id, a);
    const during = {};
    try {
      await docker("pause", cfg.redisContainer);
      during.join = await join(ev.id, b);
      during.me = await me(ev.id, b);
      during.meConfirmed = await me(ev.id, a);
    } finally { await unpause(); }
    t.check("join while Redis paused -> 503 REDIS_ADMISSION_UNAVAILABLE", during.join.status === 503 && during.join.code === "REDIS_ADMISSION_UNAVAILABLE", brief(during.join));
    t.check("the join 503 carries outcome UNKNOWN and Retry-After: 2", during.join.body?.outcome === "UNKNOWN" && during.join.headers?.["retry-after"] === "2", { outcome: during.join.body?.outcome, retryAfter: during.join.headers?.["retry-after"] });
    t.check("status (user without a database registration) while paused -> 503 REDIS_ADMISSION_UNAVAILABLE", during.me.status === 503 && during.me.code === "REDIS_ADMISSION_UNAVAILABLE", brief(during.me));
    t.check("a status 503 has no `outcome` (nothing can have changed) but carries Retry-After", !("outcome" in (during.me.body ?? {})) && during.me.headers?.["retry-after"] === "2", { outcome: during.me.body?.outcome, retryAfter: during.me.headers?.["retry-after"] });
    t.check("503 problem body has title/status/detail/instance/code and no stack or exception text", ["title", "status", "detail", "instance", "code"].every((k) => k in during.join.body) && !/Exception|at com\.|lettuce|redis\./i.test(during.join.text), Object.keys(during.join.body));
    t.note(`status for a user who already has a CONFIRMED database registration, Redis paused: ${brief(during.meConfirmed)} (answered from Postgres)`);
    const t0 = Date.now();
    let rec = null;
    while (Date.now() - t0 < 20_000) { rec = await me(ev.id, b); if (rec.status === 200) break; await sleep(500); }
    t.check("after unpause the service recovers (status 200)", rec?.status === 200, `${brief(rec)} after ${Date.now() - t0} ms`);
    const pr = await settle(ev.id, b, 40_000);
    const end = pr.last?.body?.status;
    t.check("the 503 user reaches a terminal state (CONFIRMED / NOT_REGISTERED / FAILED), never permanently QUEUED", pr.reached, `${end}${pr.last?.body?.reason ? "/" + pr.last.body.reason : ""} after ${pr.ms} ms (min-idle ${process.env.ACTIVITY_REGISTRATION_MIN_IDLE ?? "30s default"})`);
    if (end === "NOT_REGISTERED" || end === "FAILED") {
      const j = await join(ev.id, b);
      t.check("a retried join then works (202)", j.status === 202, brief(j));
      t.check("and reaches CONFIRMED", (await confirmed(ev.id, b)).reached);
    } else {
      const j = await join(ev.id, b);
      t.check("a retried join after CONFIRMED is the idempotent 200", j.status === 200 && j.body?.status === "CONFIRMED", brief(j));
    }
    await consistent(t, ev.id, 5, "after the outage");
  });

  await scenario("9b", "Cancel while Redis is paused (consistency)", async (t) => {
    const ev = await createEvent("9b", { title: "cancel during outage", capacity: 3 });
    const a = await users[0].bearer();
    await join(ev.id, a);
    await confirmed(ev.id, a);
    let d;
    try { await docker("pause", cfg.redisContainer); d = await cancel(ev.id, a); } finally { await unpause(); }
    t.check("DELETE while paused -> 204 (database cancel succeeds)", d.status === 204, brief(d));
    await sleep(1500);
    const s = await me(ev.id, a);
    t.check("after recovery status is NOT_REGISTERED", s.body?.status === "NOT_REGISTERED", brief(s));
    await consistent(t, ev.id, 3, "after the cancel during the outage");
    const rj = await join(ev.id, a);
    t.check("re-join after that cancel -> 202 and CONFIRMED", rj.status === 202 && (await confirmed(ev.id, a)).reached, brief(rj));
  });

  await scenario("9c", "Processing after a Redis outage: the 503 users are never stuck QUEUED", async (t) => {
    if (users.length < 4) notRun("needs at least 4 throwaway users");
    const ev = await createEvent("9c", { title: "post-outage processing", capacity: 5 });
    const [b, c, d] = [await users[1].bearer(), await users[2].bearer(), await users[3].bearer()];
    let j503, j503b;
    try { await docker("pause", cfg.redisContainer); [j503, j503b] = await Promise.all([join(ev.id, b), join(ev.id, c)]); } finally { await unpause(); }
    t.check("two joins during the outage -> 503 with outcome UNKNOWN", j503.status === 503 && j503b.status === 503 && j503.body?.outcome === "UNKNOWN", [brief(j503), brief(j503b)]);
    const first = await me(ev.id, b);
    t.note(`user b: first status read right after unpause = ${brief(first)} (a 503 join may still have been executed by Redis once it resumed)`);
    const [pb, pc] = await Promise.all([settle(ev.id, b, 40_000), settle(ev.id, c, 40_000)]);
    t.check("both 503 users end CONFIRMED / NOT_REGISTERED / FAILED within 40 s", pb.reached && pc.reached, `b: ${pb.last?.body?.status} after ${pb.ms} ms; c: ${pc.last?.body?.status} after ${pc.ms} ms`);
    await sleep(2000);
    const jd = await join(ev.id, d);
    const pd = await confirmed(ev.id, d, 15_000);
    t.check("a fresh join after recovery (user d) reaches CONFIRMED (poller still working)", jd.status === 202 && pd.reached, `${brief(jd)}; ${pd.last?.body?.status} after ${pd.ms} ms`);
    t.note(`stream group: ${(await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ")}`);
    if (dbEnabled) {
      // users whose join was lost are NOT_REGISTERED and may re-join; the rest are confirmed; no seat leaks
      for (const [name, tok, st] of [["b", b, pb], ["c", c, pc]]) if (st.last?.body?.status !== "CONFIRMED") await join(ev.id, tok);
      await Promise.all([confirmed(ev.id, b), confirmed(ev.id, c)]);
      await consistent(t, ev.id, 5, "after settling");
    }
  });

  await scenario("R8", "Pending-entry recovery: admitted users, then Redis paused across several poller cycles -> all reach CONFIRMED", async (t) => {
    const group = (await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ");
    const ev = await createEvent("R8", { title: "R8 pending recovery", capacity: 20 });
    const pool = Array.from({ length: 6 }, (_, i) => extraUser(`r8-${i}`));
    const toks = await Promise.all(pool.map((u) => u.bearer()));
    const rs = await Promise.all(toks.map((tok) => join(ev.id, tok)));
    t.check("6 joins admitted before the outage (202 QUEUED, or already CONFIRMED)", rs.every((r) => r.status === 202), rs.map((r) => r.status));
    const tPause = Date.now();
    try { await docker("pause", cfg.redisContainer); await sleep(5000); } finally { await unpause(); }
    t.note(`Redis was paused ${Date.now() - tPause} ms (poller delay 1 s, Redis timeout 2 s: several poll cycles fail or lose a reply)`);
    const t0 = Date.now();
    const ps = await Promise.all(toks.map((tok) => settle(ev.id, tok, 45_000)));
    const ends = ps.map((p) => `${p.last?.body?.status}${p.last?.body?.reason ? "/" + p.last.body.reason : ""}@${p.ms}ms`);
    t.check("every admitted user ends CONFIRMED (a lost delivery is reclaimed after min-idle) and none stays QUEUED", ps.every((p) => p.last?.body?.status === "CONFIRMED"), ends);
    t.note(`time from unpause until the slowest user was CONFIRMED: ${Math.max(...ps.map((p) => p.ms))} ms (ACTIVITY_REGISTRATION_MIN_IDLE=${process.env.ACTIVITY_REGISTRATION_MIN_IDLE ?? "30s default"})`);
    await sleep(2500);
    const after = (await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ");
    t.check("stream group has no pending entries afterwards", /pending 0 /.test(after), after);
    await consistent(t, ev.id, 20, "after the outage");
    t.note(`group before: ${group}`);

    // phase 2: the joins themselves are sent while Redis is paused (503 UNKNOWN), then Redis resumes: Redis may
    // execute the buffered admissions and the poller's reads in an order that loses a delivery reply (the old defect)
    const pool2 = Array.from({ length: 6 }, (_, i) => extraUser(`r8b-${i}`));
    const toks2 = await Promise.all(pool2.map((u) => u.bearer()));
    let during;
    try {
      await docker("pause", cfg.redisContainer);
      during = await Promise.all(toks2.map((tok) => join(ev.id, tok)));
    } finally { await unpause(); }
    const t1 = Date.now();
    t.check("6 joins sent while Redis was paused -> all 503 outcome UNKNOWN", during.every((r) => r.status === 503 && r.body?.outcome === "UNKNOWN"), during.map((r) => r.status));
    const ps2 = await Promise.all(toks2.map((tok) => settle(ev.id, tok, 45_000)));
    t.check("every one of them reaches a terminal state within 45 s (none stays QUEUED)", ps2.every((p) => p.reached), ps2.map((p) => `${p.last?.body?.status}@${p.ms}ms`));
    // the 503 join may or may not have executed: those NOT_REGISTERED simply retry
    const retry = await Promise.all(toks2.map(async (tok, i) => ps2[i].last?.body?.status === "NOT_REGISTERED" ? join(ev.id, tok) : null));
    await Promise.all(toks2.map((tok) => confirmed(ev.id, tok, 20_000)));
    const executed = ps2.filter((p) => p.last?.body?.status === "CONFIRMED").length;
    t.note(`phase 2: ${executed} of 6 buffered admissions were executed by Redis on resume; ${retry.filter(Boolean).length} had to re-join; slowest terminal state ${Math.max(...ps2.map((p) => p.ms))} ms after unpause (>= ${process.env.ACTIVITY_REGISTRATION_MIN_IDLE ?? "30s"} would indicate the reclaim path); total wait ${Date.now() - t1} ms`);
    await sleep(2000);
    t.check("12 users in total are CONFIRMED, no pending entries, counters consistent", !dbEnabled || ((await dbConfirmedRegistrations(ev.id)) === 12 && /pending 0 /.test((await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " "))), dbEnabled ? await dbConfirmedRegistrations(ev.id) : "psql off");
    await consistent(t, ev.id, 20, "phase 2");
  });

  // ---------------------------------------------------------------------------------- restarts
  await scenario(10, "Delayed async processing: poller off then on", async (t) => {
    const ctl = process.env.E2E_ACTIVITY_CONTROL;
    if (!ctl) notRun("E2E_ACTIVITY_CONTROL not set (path to activity-control.sh)");
    const ev = await createEvent(10, { title: "delayed processing", capacity: 3 });
    try {
      await restartActivity("poller-off", t);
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
      t.check("the event detail does not count the queued admission (registeredCount 0)", (await eventDetail(ev.id, a2)).body?.registeredCount === 0);
      t.check("my registrations has no row for a request that is only QUEUED", (await myRegistrations("scope=all", a2)).body.items.every((r) => r.eventId !== ev.id));
      t.note(`stream groupevent:registrations XLEN=${await redis("XLEN", "groupevent:registrations")}`);
      if (dbEnabled) t.check("db seats_taken === 0 while unprocessed", (await dbSeatsTaken(ev.id)) === 0);
    } finally {
      await restartActivity("poller-on", t);
    }
    const a3 = await users[0].bearer();
    const p = await confirmed(ev.id, a3, 30_000);
    t.check("after the poller restarts the queued request reaches CONFIRMED", p.reached, `${p.reached ? "CONFIRMED" : p.last?.body?.status} after ${p.ms} ms`);
    await consistent(t, ev.id, 3, "after processing");
  });

  await scenario("R3", "Queued-then-cancelled: admission accepted, admin cancels before processing -> FAILED / CANCELLED, seat restored", async (t) => {
    const ctl = process.env.E2E_ACTIVITY_CONTROL;
    if (!ctl) notRun("E2E_ACTIVITY_CONTROL not set (path to activity-control.sh)");
    if (!dbEnabled) notRun("POSTGRES_* not set (Redis / db cross-checks are the point of this scenario)");
    const [ua, ub, uc] = [extraUser("r3a"), extraUser("r3b"), extraUser("r3c")];
    const [ta, tb, tc] = [await ua.bearer(), await ub.bearer(), await uc.bearer()];
    let ev;
    try {
      await restartActivity("poller-off", t);
      ev = await createEvent("R3", { title: "R3 queued then cancelled", capacity: 3 });
      const [ja, jb] = await Promise.all([join(ev.id, ta), join(ev.id, tb)]);
      t.check("A and B are admitted (202 QUEUED) while the consumer is off", ja.status === 202 && jb.status === 202 && ja.body?.status === "QUEUED" && jb.body?.status === "QUEUED", [brief(ja), brief(jb)]);
      t.check("redis counter 1 (2 seats reserved), admitted set 2, db seats 0", (await redisSeats(ev.id)) === "1" && (await redisAdmitted(ev.id)) === 2 && (await dbSeatsTaken(ev.id)) === 0, { counter: await redisSeats(ev.id), admitted: await redisAdmitted(ev.id) });
      const c = await adminCancelEvent(ev.id);
      t.check("admin cancels the event while both are still QUEUED -> 204", c.status === 204, brief(c));
      const jc = await join(ev.id, tc);
      t.check("C (new) joining now -> 409 CANCELLED at admission; counter unchanged (1)", jc.status === 409 && jc.code === "CANCELLED" && (await redisSeats(ev.id)) === "1", brief(jc));
      const ja2 = await join(ev.id, ta);
      t.check("A (already admitted) keeps the idempotent answer 202 QUEUED", ja2.status === 202 && ja2.body?.status === "QUEUED", brief(ja2));
    } finally {
      await restartActivity("poller-on", t);
    }
    if (!ev) return;
    const t0 = Date.now();
    const [pa, pb] = await Promise.all([settle(ev.id, ta, 40_000), settle(ev.id, tb, 40_000)]);
    t.check("after the consumer starts, A and B end FAILED with reason CANCELLED and registration null", [pa, pb].every((p) => p.last?.body?.status === "FAILED" && p.last.body.reason === "CANCELLED" && p.last.body.registration === null), [pa, pb].map((p) => `${p.last?.body?.status}/${p.last?.body?.reason} after ${p.ms} ms`));
    t.check("db rows are FAILED/CANCELLED x2; seats_taken 0", JSON.stringify((await dbRegistrationRows(ev.id)).sort()) === JSON.stringify(["FAILED/CANCELLED", "FAILED/CANCELLED"]) && (await dbSeatsTaken(ev.id)) === 0, await dbRegistrationRows(ev.id));
    t.check("redis counter restored to capacity 3, admitted set empty (no leaked seat)", (await redisSeats(ev.id)) === "3" && (await redisAdmitted(ev.id)) === 0, { counter: await redisSeats(ev.id), admitted: await redisAdmitted(ev.id) });
    const gi = (await redis("XINFO", "GROUPS", "groupevent:registrations")).replace(/\s+/g, " ");
    t.note(`stream group after processing: ${gi}; FAILED seen ${Date.now() - t0} ms after the consumer came back`);
    // a second user can still join an OPEN event
    const open = await createEvent("R3", { title: "R3 open event for the second user", capacity: 2 });
    const jo = await join(open.id, tb);
    t.check("B joins an OPEN event afterwards: 202 and CONFIRMED", jo.status === 202 && (await confirmed(open.id, tb)).reached, brief(jo));
    await consistent(t, open.id, 2, "open event");
    shared.r3 = { eventId: ev.id, ua, ub, ta, tb };
  });

  await scenario("R7", "FAILED state: visible, listed, not blocking; re-join is evaluated afresh", async (t) => {
    if (!shared.r3) notRun("R3 did not run or failed to set up the FAILED registrations");
    const { eventId, ta, tb } = shared.r3;
    const s = await me(eventId, ta);
    t.check("status FAILED with reason CANCELLED and registration null", s.body?.status === "FAILED" && s.body?.reason === "CANCELLED" && s.body?.registration === null, s.body);
    const mine = await allPages((p) => myRegistrations(`scope=all&size=50&page=${p}`, ta));
    const row = mine.items.find((r) => r.eventId === eventId);
    t.check("my registrations lists the row as FAILED next to eventStatus CANCELLED", row?.registrationStatus === "FAILED" && row?.eventStatus === "CANCELLED", row);
    const d = await cancel(eventId, ta);
    t.check("DELETE on a FAILED registration -> 204 and the state is unchanged (FAILED)", d.status === 204 && (await me(eventId, ta)).body?.status === "FAILED", brief(d));
    const rj = await join(eventId, ta);
    t.check("re-join is not blocked as a duplicate: it is evaluated afresh (409 CANCELLED, the real cause still holds)", rj.status === 409 && rj.code === "CANCELLED", brief(rj));
    t.check("FAILED row is never reported as an active registration (not 200 / 202)", ![200, 202].includes(rj.status));
    if (dbEnabled) {
      t.check("the refused re-joins changed no counter (capacity 3, admitted 0, seats 0)", (await redisSeats(eventId)) === "3" && (await redisAdmitted(eventId)) === 0 && (await dbSeatsTaken(eventId)) === 0);
      t.check("and B's FAILED row is likewise intact", (await me(eventId, tb)).body?.status === "FAILED");
    }
    t.note("LIMITATION: a SUCCESSFUL re-join after FAILED cannot be produced through the public API on a real stack, because every FAILED cause (cancelled, closed, not open, full) is an event state that cannot be reverted; the backend tests (GroupEventRegistrationRecoveryTests) cover it at service level.");
  });

  await scenario("R3b", "Outcome of a closed-window race: FAILED / CLOSED when the window closes while the request is queued", async (t) => {
    const ctl = process.env.E2E_ACTIVITY_CONTROL;
    if (!ctl) notRun("E2E_ACTIVITY_CONTROL not set");
    if (!dbEnabled) notRun("POSTGRES_* not set");
    const u = extraUser("r3d"), tok = await u.bearer();
    let ev;
    try {
      await restartActivity("poller-off", t);
      ev = await createEvent("R3b", { title: "R3b window closes while queued", capacity: 2, opens: -H, closes: 6000, starts: 3 * H, ends: 4 * H });
      const j = await join(ev.id, tok);
      t.check("join before the window closes -> 202 QUEUED", j.status === 202, brief(j));
      await sleep(7000);
      const late = await join(ev.id, (await users[0].bearer()));
      t.check("a join after the window closed -> 409 CLOSED", late.status === 409 && late.code === "CLOSED", brief(late));
    } finally { await restartActivity("poller-on", t); }
    if (!ev) return;
    const p = await settle(ev.id, tok, 40_000);
    t.check("the queued request ends FAILED / CLOSED (decided by Postgres at fulfillment)", p.last?.body?.status === "FAILED" && p.last.body.reason === "CLOSED", `${p.last?.body?.status}/${p.last?.body?.reason} after ${p.ms} ms`);
    await consistent(t, ev.id, 2, "after the closed-window failure");
  });
}

let fatal = null;
try { await main(); } catch (e) { fatal = e; console.error("FATAL", e); }
finally {
  try { await docker("unpause", cfg.redisContainer); } catch { /* not paused */ }
  const paused = await exec("docker", ["inspect", "-f", "{{.State.Paused}}", cfg.redisContainer]).then((r) => r.stdout.trim()).catch(() => "unknown");
  results.sort((x, y) => String(x.id).localeCompare(String(y.id), undefined, { numeric: true }));
  console.log(`\n==== SUMMARY run ${runId} (redis paused after run: ${paused}) ====`);
  for (const r of results) console.log(`${r.status.padEnd(8)} ${String(r.id).padEnd(4)} ${r.name}${r.error ? "  [" + r.error + "]" : ""}`);
  console.log("\nEvents created:");
  for (const e of events) console.log(`  ${e.id}  cap=${e.capacity}  ${e.scenario}  ${e.title}`);
  console.log("Users: " + users.map((u) => u.username).join(", ") + (admin ? `; admin ${admin.username}` : ""));
  if (process.env.E2E_OUT) writeFileSync(process.env.E2E_OUT, JSON.stringify({ runId, results, events, users: users.map((u) => u.username) }, null, 2));
  process.exitCode = fatal || results.some((r) => r.status === "FAIL") ? 1 : 0;
}
