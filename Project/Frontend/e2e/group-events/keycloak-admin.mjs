// Local-dev Keycloak setup for the Group Events harness (no dependencies).
//
// Creates the realm role `event-admin` (when absent) and a throwaway admin user holding it, using the
// Keycloak admin REST API with the master-realm admin account. Credentials come from the environment
// (KEYCLOAK_ADMIN, KEYCLOAK_ADMIN_PASSWORD, the same names as Project/.env) and are never printed.
//
//   KEYCLOAK_ADMIN=... KEYCLOAK_ADMIN_PASSWORD=... E2E_USER_PASSWORD=... \
//     node e2e/group-events/keycloak-admin.mjs otc-qa-admin-<hex>
//
// The realm role is a documented local-dev change; nothing else in the realm is touched (the built-in
// `roles` client scope already puts realm roles into the access token as realm_access.roles).
const base = process.env.E2E_KEYCLOAK_URL ?? "http://localhost:8180";
const realm = process.env.E2E_KEYCLOAK_REALM ?? "outdoor-trip";
export const ADMIN_ROLE = process.env.E2E_ADMIN_ROLE ?? "event-admin";

async function adminToken() {
  const user = process.env.KEYCLOAK_ADMIN, pass = process.env.KEYCLOAK_ADMIN_PASSWORD;
  if (!user || !pass) throw new Error("KEYCLOAK_ADMIN / KEYCLOAK_ADMIN_PASSWORD not set");
  const res = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: user, password: pass }),
  });
  if (!res.ok) throw new Error(`Keycloak admin login failed (${res.status})`);
  return (await res.json()).access_token;
}

async function kc(token, method, path, body) {
  const res = await fetch(`${base}/admin/realms/${realm}${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Idempotent: role, user (with the given password) and the role mapping. Returns what it did. */
export async function ensureEventAdmin(username, password) {
  const token = await adminToken();
  const did = [];
  let role = await kc(token, "GET", `/roles/${ADMIN_ROLE}`);
  if (role.status === 404) {
    const c = await kc(token, "POST", "/roles", { name: ADMIN_ROLE, description: "Group Events administrator (create and cancel events). Local dev, FEATURE-015." });
    if (c.status !== 201) throw new Error(`role creation failed (${c.status})`);
    did.push(`created realm role ${ADMIN_ROLE}`);
    role = await kc(token, "GET", `/roles/${ADMIN_ROLE}`);
  }
  let u = await kc(token, "GET", `/users?username=${encodeURIComponent(username)}&exact=true`);
  if (!u.json?.length) {
    const c = await kc(token, "POST", "/users", { username, email: `${username}@example.test`, firstName: "QA", lastName: "Admin", enabled: true, emailVerified: true,
      credentials: [{ type: "password", value: password, temporary: false }] });
    if (c.status !== 201) throw new Error(`user creation failed (${c.status})`);
    did.push(`created user ${username}`);
    u = await kc(token, "GET", `/users?username=${encodeURIComponent(username)}&exact=true`);
  }
  const id = u.json[0].id;
  const have = await kc(token, "GET", `/users/${id}/role-mappings/realm`);
  if (!have.json.some((r) => r.name === ADMIN_ROLE)) {
    const m = await kc(token, "POST", `/users/${id}/role-mappings/realm`, [role.json]);
    if (m.status !== 204) throw new Error(`role assignment failed (${m.status})`);
    did.push(`assigned ${ADMIN_ROLE} to ${username}`);
  }
  return did;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const username = process.argv[2], password = process.env.E2E_USER_PASSWORD;
  if (!username || !password) { console.error("usage: E2E_USER_PASSWORD=... node keycloak-admin.mjs <admin username>"); process.exit(2); }
  console.log((await ensureEventAdmin(username, password)).join("\n") || "nothing to do (role, user and mapping already exist)");
}
