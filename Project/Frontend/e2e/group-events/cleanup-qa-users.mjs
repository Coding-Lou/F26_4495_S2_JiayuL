// Lists (and, only when asked, deletes) the throwaway Keycloak users the Group Events harness created.
//
// The harness creates users named `otc-qa-<runid>-<n>` and `otc-qa-admin-<runid>`. This script matches
// ONLY that prefix, and by default it only lists: nothing is changed without --delete.
//
//   KEYCLOAK_ADMIN=... KEYCLOAK_ADMIN_PASSWORD=... node e2e/group-events/cleanup-qa-users.mjs            # list
//   KEYCLOAK_ADMIN=... KEYCLOAK_ADMIN_PASSWORD=... node e2e/group-events/cleanup-qa-users.mjs --delete   # delete them
// (--all prints every matching name instead of the first 15; --prefix=perf-lab- targets the Performance Lab's users.)
//
// It never touches the realm role `event-admin` (the demo and the dev realm may still need it), other
// users, the activity database, or Redis. Registrations those users made stay in the database as rows
// keyed by an opaque subject id and become unreachable (nobody can sign in as that subject); events the
// harness created are titled with the harness prefix and can be cancelled by an administrator.
//
// Environment: KEYCLOAK_ADMIN, KEYCLOAK_ADMIN_PASSWORD (never printed); optional E2E_KEYCLOAK_URL
// (default http://localhost:8180), E2E_KEYCLOAK_REALM (default outdoor-trip).
const base = process.env.E2E_KEYCLOAK_URL ?? "http://localhost:8180";
const realm = process.env.E2E_KEYCLOAK_REALM ?? "outdoor-trip";
// Only these two prefixes can be targeted (the harness's and the Performance Lab's users); anything else is refused.
const requested = process.argv.find((a) => a.startsWith("--prefix="))?.slice("--prefix=".length) ?? "otc-qa-";
if (!["otc-qa-", "perf-lab-"].includes(requested)) { console.error("--prefix must be otc-qa- or perf-lab-"); process.exit(2); }
const PREFIX = requested;
const doDelete = process.argv.includes("--delete");

const user = process.env.KEYCLOAK_ADMIN, pass = process.env.KEYCLOAK_ADMIN_PASSWORD;
if (!user || !pass) { console.error("Set KEYCLOAK_ADMIN and KEYCLOAK_ADMIN_PASSWORD."); process.exit(2); }

const login = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: user, password: pass }),
});
if (!login.ok) { console.error(`Keycloak admin login failed (${login.status})`); process.exit(1); }
const auth = { authorization: `Bearer ${(await login.json()).access_token}` };

// `search` is a substring match; keep only usernames that really start with the prefix.
const res = await fetch(`${base}/admin/realms/${realm}/users?search=${encodeURIComponent(PREFIX)}&max=5000`, { headers: auth });
if (!res.ok) { console.error(`user search failed (${res.status})`); process.exit(1); }
const users = (await res.json()).filter((u) => typeof u.username === "string" && u.username.startsWith(PREFIX));

if (users.length === 0) { console.log(`No users named ${PREFIX}* in realm ${realm}.`); process.exit(0); }
const LIMIT = process.argv.includes("--all") ? Infinity : 15; // keep the listing readable; --all prints every name
users.slice(0, LIMIT).forEach((u) => console.log(`${doDelete ? "delete" : "found "} ${u.username}`));
if (users.length > LIMIT) console.log(`... and ${users.length - LIMIT} more (use --all to list every name)`);

if (!doDelete) { console.log(`\n${users.length} user(s) match. Re-run with --delete to remove them.`); process.exit(0); }
let failed = 0;
for (const u of users) {
  const d = await fetch(`${base}/admin/realms/${realm}/users/${u.id}`, { method: "DELETE", headers: auth });
  if (d.status !== 204) { failed++; console.error(`could not delete ${u.username} (${d.status})`); }
}
console.log(`\nDeleted ${users.length - failed} of ${users.length}.`);
process.exit(failed ? 1 : 0);
