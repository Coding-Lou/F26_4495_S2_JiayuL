// Small helpers for the Group Events API harness (no dependencies).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const run = promisify(execFile);

export const cfg = {
  activity: process.env.E2E_ACTIVITY_URL ?? "http://localhost:8084",
  trail: process.env.E2E_TRAIL_URL ?? "http://localhost:8082",
  postgresContainer: process.env.E2E_POSTGRES_CONTAINER ?? "outdoor-postgres",
  redisContainer: process.env.E2E_REDIS_CONTAINER ?? "outdoor-redis",
  db: process.env.E2E_ACTIVITY_DB ?? "activity_db",
};

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One HTTP call. Never throws on HTTP status; returns { status, body, ms, code }. */
export async function api(method, path, { token, body, timeoutMs = 15_000 } = {}) {
  const t0 = performance.now();
  const res = await fetch(cfg.activity + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: res.status, body: json, text, ms: Math.round(performance.now() - t0), code: json?.code ?? null, headers: Object.fromEntries(res.headers) };
}

export const join = (id, token) => api("POST", `/api/group-events/${id}/registrations`, { token });
export const me = (id, token) => api("GET", `/api/group-events/${id}/registrations/me`, { token });
export const cancel = (id, token) => api("DELETE", `/api/group-events/${id}/registrations`, { token });
/** Admin-only (realm role event-admin): cancels the event. */
export const adminCancel = (id, token) => api("POST", `/api/group-events/${id}/cancel`, { token });
export const listEvents = (query, token) => api("GET", `/api/group-events${query ? "?" + query : ""}`, { token });
export const eventDetail = (id, token) => api("GET", `/api/group-events/${id}`, { token });
export const myRegistrations = (query, token) => api("GET", `/api/group-events/registrations/me${query ? "?" + query : ""}`, { token });

/** Walks every page of a list endpoint (size 50) and returns all items. */
export async function allPages(fetchPage, { maxPages = 40 } = {}) {
  const items = [];
  for (let page = 0; page < maxPages; page++) {
    const r = await fetchPage(page);
    if (r.status !== 200) return { items, error: r };
    items.push(...r.body.items);
    if (page + 1 >= r.body.totalPages) return { items, totalItems: r.body.totalItems };
  }
  return { items, truncated: true };
}

/** Poll /registrations/me until `done(state)`; returns { last, ms, reads }. */
export async function pollStatus(id, token, done, { timeoutMs = 20_000, everyMs = 100 } = {}) {
  const t0 = performance.now();
  let reads = 0, last = null;
  while (performance.now() - t0 < timeoutMs) {
    last = await me(id, token);
    reads++;
    if (last.status === 200 && done(last.body.status)) return { last, ms: Math.round(performance.now() - t0), reads, reached: true };
    await sleep(everyMs);
  }
  return { last, ms: Math.round(performance.now() - t0), reads, reached: false };
}

export const dbEnabled = Boolean(process.env.POSTGRES_USER && process.env.POSTGRES_PASSWORD);

/** SQL through `docker exec psql`, only for rows this harness created. */
export async function psql(sql) {
  if (!dbEnabled) throw new Error("POSTGRES_USER / POSTGRES_PASSWORD not set");
  const { stdout } = await run("docker", [
    "exec", "-e", "PGPASSWORD", cfg.postgresContainer, "psql", "-U", process.env.POSTGRES_USER, "-d", cfg.db, "-At", "-F", "|", "-c", sql,
  ], { env: { ...process.env, PGPASSWORD: process.env.POSTGRES_PASSWORD } });
  return stdout.trim();
}

export const assertId = (id) => { if (!UUID_RE.test(id)) throw new Error("not a uuid"); return id; };
export const dbSeatsTaken = async (id) => Number(await psql(`select seats_taken from group_events where id='${assertId(id)}'`));
export const dbActiveRegistrations = async (id) =>
  Number(await psql(`select count(*) from event_registrations where event_id='${assertId(id)}' and status in ('CONFIRMED','PENDING','WAITLISTED','REVIEW')`));
export const dbConfirmedRegistrations = async (id) =>
  Number(await psql(`select count(*) from event_registrations where event_id='${assertId(id)}' and status='CONFIRMED'`));
/** "STATUS/reason" of every registration row of the event, oldest first (own harness events only). */
export const dbRegistrationRows = async (id) =>
  (await psql(`select status || coalesce('/' || failure_reason, '') from event_registrations where event_id='${assertId(id)}' order by created_at`)).split("\n").filter(Boolean);
/**
 * TEST-DATA SETUP ONLY (seed.mjs, "completed" event). No API completes an event. Marks one event
 * the caller created itself as COMPLETED; nothing else is written. The Redis admission meta is NOT
 * synchronised, so a join to it is admitted and then fails at fulfillment (FAILED / CLOSED).
 */
export const dbMarkCompletedForSeed = (id) => psql(`update group_events set status='COMPLETED', updated_at=now() where id='${assertId(id)}'`);

/** Read-only Redis inspection (own keys / stream metadata only). */
export async function redis(...args) {
  const { stdout } = await run("docker", ["exec", cfg.redisContainer, "redis-cli", ...args]);
  return stdout.trim();
}
export const redisSeats = (id) => redis("GET", `groupevent:${assertId(id)}:seats`);
export const redisAdmitted = async (id) => Number(await redis("SCARD", `groupevent:${assertId(id)}:admitted`));

export async function docker(...args) { return run("docker", args); }

export async function healthy(timeoutMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try { const r = await fetch(cfg.activity + "/actuator/health", { signal: AbortSignal.timeout(2000) }); if (r.ok) return true; } catch { /* retry */ }
    await sleep(500);
  }
  return false;
}
