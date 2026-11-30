// Keycloak access for the lab: idempotent provisioning of synthetic users `perf-lab-NNNN` through the
// admin API, and password-grant tokens on the demo-only client `demo-seeder`. Tokens live only in
// memory of the run that fetched them; nothing here logs a token, a password or an email.
import { runPool } from "./load.js";

export const userName = (cfg, n) => `${cfg.userPrefix}${String(n).padStart(4, "0")}`;

function decodeSub(accessToken) {
  try { return JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString()).sub ?? null; } catch { return null; }
}

async function formPost(url, fields, timeoutMs = 20_000) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json };
}

export async function adminToken(cfg) {
  const { kcAdmin, kcAdminPassword } = cfg.secrets;
  if (!kcAdmin || !kcAdminPassword) throw new Error("Keycloak admin credentials are not configured (deploy/local-demo/.env.demo)");
  const r = await formPost(`${cfg.keycloakBase}/realms/master/protocol/openid-connect/token`, {
    grant_type: "password", client_id: "admin-cli", username: kcAdmin, password: kcAdminPassword,
  });
  if (r.status !== 200 || !r.json?.access_token) throw new Error(`Keycloak admin login failed (HTTP ${r.status})`);
  return r.json.access_token;
}

async function kc(cfg, token, method, path, body) {
  const res = await fetch(`${cfg.keycloakBase}/admin/realms/${cfg.realm}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json };
}

/** Usernames that already exist with the lab prefix (paged). */
async function existingUsernames(cfg, token) {
  const have = new Set();
  for (let first = 0; first < 20_000; first += 500) {
    const r = await kc(cfg, token, "GET", `/users?search=${encodeURIComponent(cfg.userPrefix)}&briefRepresentation=true&first=${first}&max=500`);
    if (r.status !== 200) throw new Error(`Keycloak user listing failed (HTTP ${r.status})`);
    for (const u of r.json) if (u.username?.startsWith(cfg.userPrefix)) have.add(u.username);
    if (r.json.length < 500) break;
  }
  return have;
}

/** Idempotently creates perf-lab-0001..count; reuses existing users. Returns { created, reused }. */
export async function ensureUsers(cfg, count, { concurrency = 8, onProgress, signal } = {}) {
  const token = await adminToken(cfg);
  const have = await existingUsernames(cfg, token);
  const missing = [];
  for (let n = 1; n <= count; n++) if (!have.has(userName(cfg, n))) missing.push(n);
  let created = 0, done = 0;
  await runPool(missing, concurrency, async (n) => {
    if (signal?.aborted) return;
    const username = userName(cfg, n);
    const r = await kc(cfg, token, "POST", "/users", {
      username, email: `${username}@perf-lab.invalid`, firstName: "Perf", lastName: "Lab", enabled: true, emailVerified: true,
      credentials: [{ type: "password", value: cfg.secrets.userPassword, temporary: false }],
    });
    if (r.status === 201) created++;
    else if (r.status !== 409) throw new Error(`Keycloak user creation failed (HTTP ${r.status})`);
    done++;
    if (onProgress && (done % 10 === 0 || done === missing.length)) onProgress(done, missing.length);
  });
  return { created, reused: count - missing.length };
}

/** Password-grant token for one user on demo-seeder. Returns { accessToken, sub, expiresAt }. */
export async function tokenFor(cfg, username) {
  const r = await formPost(`${cfg.keycloakBase}/realms/${cfg.realm}/protocol/openid-connect/token`, {
    grant_type: "password", client_id: "demo-seeder", client_secret: cfg.secrets.seederSecret,
    username, password: cfg.secrets.userPassword, scope: "openid profile email",
  });
  if (r.status !== 200 || !r.json?.access_token) throw new Error(`Token request failed for ${username} (HTTP ${r.status})`);
  return { accessToken: r.json.access_token, sub: decodeSub(r.json.access_token), expiresAt: Date.now() + (r.json.expires_in ?? 300) * 1000 };
}

/** Tokens for perf-lab users from..to (1-based, inclusive), bounded concurrency. Returns an array aligned to index. */
export async function fetchTokens(cfg, from, to, { concurrency = 16, onProgress, signal } = {}) {
  const items = [];
  for (let n = from; n <= to; n++) items.push(n);
  const out = new Array(items.length);
  let done = 0;
  await runPool(items, concurrency, async (n, idx) => {
    if (signal?.aborted) return;
    const t = await tokenFor(cfg, userName(cfg, n));
    out[idx] = { id: userName(cfg, n), n, token: t.accessToken, sub: t.sub, expiresAt: t.expiresAt };
    done++;
    if (onProgress && (done % 25 === 0 || done === items.length)) onProgress(done, items.length);
  });
  return out;
}

export const adminTokenFor = (cfg) => tokenFor(cfg, cfg.adminUser);
