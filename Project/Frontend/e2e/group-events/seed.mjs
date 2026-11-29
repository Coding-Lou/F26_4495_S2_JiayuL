#!/usr/bin/env node
/*
 * Creates fresh Group Events through POST /api/group-events (API only) for manual or browser
 * UI testing and prints their ids. Same env as run.mjs (E2E_USER_PASSWORD required; the
 * organizer is the throwaway user otc-qa-seed-<runid>; POSTGRES_* needed for the CANCELLED one).
 * Events: open-20 (20 seats), open-1 (1 seat), full-1 (1 seat, already taken by a second user),
 * cancelled (status set by the documented SQL exception), not-open (registration opens in 1 h),
 * closing (registration closes 90 s after creation).
 * Note (see the runbook): joining cancelled / not-open / closed events is admitted by the backend
 * (202 QUEUED) and then never completes, so those are the way to see the UI's "still processing" state.
 */
import { randomBytes } from "node:crypto";
import { TestUser } from "./keycloak.mjs";
import { api, join, pollStatus, dbEnabled, dbCancelEvent, cfg } from "./helpers.mjs";

const password = process.env.E2E_USER_PASSWORD;
if (!password) { console.error("E2E_USER_PASSWORD is required"); process.exit(2); }
const runId = process.env.E2E_RUN_ID ?? randomBytes(3).toString("hex");
const org = new TestUser(`otc-qa-seed-${runId}`, password);
const filler = new TestUser(`otc-qa-seed-${runId}-b`, password);
const trails = await (await fetch(cfg.trail + "/api/trails")).json();
const trailId = trails[0].id;
const H = 3_600_000, D = 24 * H, iso = (ms) => new Date(Date.now() + ms).toISOString();

async function create(title, capacity, { opens = -H, closes = 7 * D, starts = 8 * D } = {}) {
  const r = await api("POST", "/api/group-events", { token: await org.bearer(), body: {
    trailId, title: `[otc-qa ${runId}] ${title}`, description: "Seeded by e2e/group-events/seed.mjs", capacity,
    registrationOpensAt: iso(opens), registrationClosesAt: iso(closes), startsAt: iso(starts), endsAt: iso(starts + 2 * H) } });
  if (r.status !== 201) throw new Error(`${title}: ${r.status} ${r.text.slice(0, 160)}`);
  return r.body.id;
}
const out = {};
out["open-20"] = await create("open 20 seats", 20);
out["open-1"] = await create("open 1 seat", 1);
out["full-1"] = await create("full (1/1)", 1);
const fb = await filler.bearer();
await join(out["full-1"], fb);
const p = await pollStatus(out["full-1"], fb, (s) => s === "CONFIRMED");
if (!p.reached) throw new Error("filler registration did not confirm");
out["not-open"] = await create("registration not open yet", 5, { opens: H, closes: 2 * H, starts: 3 * H });
out["closing"] = await create("registration closes in 90 s", 5, { opens: -H, closes: 90_000, starts: 2 * H });
if (dbEnabled) { out["cancelled"] = await create("cancelled event", 5); await dbCancelEvent(out["cancelled"]); }
else console.error("cancelled event skipped: no POSTGRES_* env");
console.log(JSON.stringify({ runId, organizer: org.username, filler: filler.username, trailId, events: out }, null, 2));
