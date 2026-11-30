#!/usr/bin/env node
/*
 * Creates a fresh, labelled set of Group Events through the real API (admin identity) for manual or
 * browser UI testing and prints their ids as JSON. Same env as run.mjs: E2E_USER_PASSWORD (required),
 * an admin (E2E_ADMIN_USER, or KEYCLOAK_ADMIN + KEYCLOAK_ADMIN_PASSWORD to create otc-qa-admin-<runid>),
 * POSTGRES_* only for the one SQL step described below.
 *
 *   open-20        20 seats, registration open, starts in 8 days
 *   open-1         1 seat, open
 *   full-1         1 seat, already taken (CONFIRMED) by the filler user
 *   not-open       registration opens in 1 h
 *   closing-90s    registration closes 90 s after creation (shows the open -> closed transition)
 *   closed-window  registration window already closed (join -> 409 CLOSED)
 *   cancelled      cancelled through POST .../cancel (join -> 409 CANCELLED)
 *   cancelled-with-registration   cancelled while the `ui-a` user is CONFIRMED on it
 *                                 (My Events: eventStatus CANCELLED + registrationStatus CONFIRMED)
 *   past-registered   already ended; `ui-a` was CONFIRMED on it (scope=past)
 *   completed      TEST-DATA SETUP BY SQL: no API completes an event, so the one row this script created
 *                  is updated with `status='COMPLETED'` (nothing else is written). The Redis admission meta
 *                  is not synchronised, so a join there is admitted and then ends FAILED / CLOSED.
 *                  NOT RUN without POSTGRES_USER / POSTGRES_PASSWORD.
 * Users: ui-a (registered on open-20, cancelled-with-registration, past-registered), ui-b (no registrations),
 * filler. Their password and names are written to the file named by E2E_CREDENTIALS_FILE (mode 0600) when
 * set; the password is never printed.
 */
import { randomBytes } from "node:crypto";
import { writeFileSync, chmodSync } from "node:fs";
import { TestUser } from "./keycloak.mjs";
import { ensureEventAdmin } from "./keycloak-admin.mjs";
import { api, join, adminCancel, pollStatus, sleep, dbEnabled, dbMarkCompletedForSeed, cfg } from "./helpers.mjs";

const password = process.env.E2E_USER_PASSWORD;
if (!password) { console.error("E2E_USER_PASSWORD is required"); process.exit(2); }
const runId = process.env.E2E_RUN_ID ?? randomBytes(3).toString("hex");
const adminName = process.env.E2E_ADMIN_USER ?? `otc-qa-admin-${runId}`;
if (!process.env.E2E_ADMIN_USER) {
  if (!process.env.KEYCLOAK_ADMIN) { console.error("Set E2E_ADMIN_USER or KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD"); process.exit(2); }
  await ensureEventAdmin(adminName, password);
}
const admin = new TestUser(adminName, password);
const uiA = new TestUser(`otc-qa-ui-${runId}-a`, password);
const uiB = new TestUser(`otc-qa-ui-${runId}-b`, password);
const filler = new TestUser(`otc-qa-ui-${runId}-filler`, password);
const trails = await (await fetch(cfg.trail + "/api/trails")).json();
const trailId = trails[0].id;
const H = 3_600_000, D = 24 * H, iso = (ms) => new Date(Date.now() + ms).toISOString();

async function create(title, capacity, { opens = -H, closes = 7 * D, starts = 8 * D, ends = starts + 2 * H } = {}) {
  const r = await api("POST", "/api/group-events", { token: await admin.bearer(), body: {
    trailId, title: `[otc-qa ${runId}] ${title}`, description: "Seeded by e2e/group-events/seed.mjs for UI testing.", capacity,
    registrationOpensAt: iso(opens), registrationClosesAt: iso(closes), startsAt: iso(starts), endsAt: iso(ends) } });
  if (r.status !== 201) throw new Error(`${title}: ${r.status} ${r.text.slice(0, 160)}`);
  return r.body.id;
}
const joinAndConfirm = async (eventId, user) => {
  const tok = await user.bearer();
  const j = await join(eventId, tok);
  if (j.status !== 202 && j.status !== 200) throw new Error(`join ${eventId}: ${j.status}`);
  if (!(await pollStatus(eventId, tok, (s) => s === "CONFIRMED", { timeoutMs: 20_000 })).reached) throw new Error(`registration on ${eventId} did not confirm`);
};

const out = {};
await Promise.all([uiA.bearer(), uiB.bearer(), filler.bearer(), admin.bearer()]);
out["open-20"] = await create("open 20 seats", 20);
out["open-1"] = await create("open 1 seat", 1);
out["full-1"] = await create("full (1/1)", 1);
out["not-open"] = await create("registration not open yet", 5, { opens: H, closes: 2 * H, starts: 3 * H });
out["closing-90s"] = await create("registration closes in 90 s", 5, { opens: -H, closes: 90_000, starts: 2 * H });
out["closed-window"] = await create("registration closed", 5, { opens: -2 * H, closes: 3000, starts: 2 * H });
out["cancelled"] = await create("cancelled event", 5);
out["cancelled-with-registration"] = await create("cancelled, you are registered", 5);
out["past-registered"] = await create("already ended (you attended)", 5, { opens: -H, closes: 4500, starts: 5000, ends: 8000 });
const tPast = Date.now();
await joinAndConfirm(out["past-registered"], uiA);
await joinAndConfirm(out["full-1"], filler);
await joinAndConfirm(out["open-20"], uiA);
await joinAndConfirm(out["cancelled-with-registration"], uiA);
for (const k of ["cancelled", "cancelled-with-registration"]) {
  const c = await adminCancel(out[k], await admin.bearer());
  if (c.status !== 204) throw new Error(`cancel ${k}: ${c.status}`);
}
const sql = [];
if (dbEnabled) {
  out["completed"] = await create("completed event (status set by SQL, test-data setup)", 5, { closes: D, starts: 2 * D });
  await dbMarkCompletedForSeed(out["completed"]);
  sql.push("completed");
} else console.error("completed event NOT RUN: no POSTGRES_* env (no API completes an event)");
await sleep(Math.max(0, 9000 - (Date.now() - tPast))); // the past event has ended; the closed window has closed

const creds = { password, admin: admin.username, "ui-a": uiA.username, "ui-b": uiB.username, filler: filler.username };
if (process.env.E2E_CREDENTIALS_FILE) { writeFileSync(process.env.E2E_CREDENTIALS_FILE, JSON.stringify(creds, null, 2), { mode: 0o600 }); chmodSync(process.env.E2E_CREDENTIALS_FILE, 0o600); }
console.log(JSON.stringify({ runId, trailId, events: out, testDataSetupBySql: sql, users: { admin: admin.username, "ui-a": uiA.username, "ui-b": uiB.username, filler: filler.username },
  credentialsFile: process.env.E2E_CREDENTIALS_FILE ?? null, notSeeded: "FAILED registration (needs the poller off, see scenario R3)" }, null, 2));
