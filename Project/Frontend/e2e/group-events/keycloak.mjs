// Keycloak helper for the Group Events API harness (no dependencies).
//
// Gets a bearer token for a throwaway user by running the same Authorization
// Code + PKCE (S256) flow the web app uses, but headless: it loads the login
// page, submits the login form (or, when the user does not exist yet, the
// "Create account" registration form), reads the authorization `code` from the
// redirect Location header (the redirect target, http://localhost:5173/auth/callback,
// is never requested, so the dev server need not run), and exchanges the code
// at the token endpoint with the PKCE verifier. Realm and client are not
// changed: client `outdoor-web` stays a public PKCE client without direct grants.
//
// Passwords come from the caller (the harness reads them from the environment).
import { createHash, randomBytes } from "node:crypto";

const b64url = (buf) => buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export const keycloakConfig = {
  base: process.env.E2E_KEYCLOAK_URL ?? "http://localhost:8180",
  realm: process.env.E2E_KEYCLOAK_REALM ?? "outdoor-trip",
  clientId: process.env.E2E_KEYCLOAK_CLIENT_ID ?? "outdoor-web",
  redirectUri: process.env.E2E_REDIRECT_URI ?? "http://localhost:5173/auth/callback",
};

const unescapeHtml = (s) => s.replace(/&amp;/g, "&").replace(/&#x3D;/g, "=").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

class Jar {
  constructor() { this.cookies = new Map(); }
  absorb(res) {
    for (const line of res.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      if (value === "" || /;\s*Max-Age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header() { return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; "); }
}

async function step(jar, url, init = {}) {
  const res = await fetch(url, { ...init, redirect: "manual", headers: { ...(init.headers ?? {}), cookie: jar.header() } });
  jar.absorb(res);
  return res;
}

function formAction(html, formId) {
  const tag = html.match(new RegExp(`<form[^>]*id="${formId}"[^>]*>`));
  const action = tag && tag[0].match(/action="([^"]+)"/);
  return action ? unescapeHtml(action[1]) : null;
}

function codeFrom(res) {
  const loc = res.headers.get("location");
  if (!loc || !loc.startsWith(keycloakConfig.redirectUri)) return null;
  const url = new URL(loc);
  const error = url.searchParams.get("error");
  if (error) throw new Error(`Keycloak returned error=${error}`);
  return url.searchParams.get("code");
}

const form = (fields) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(fields).toString(),
});

/**
 * Returns { accessToken, subject, expiresAt }. When `register` is true and the
 * login is refused, the user is created through the registration form first.
 */
export async function obtainToken({ username, password, register = false }) {
  const { base, realm, clientId, redirectUri } = keycloakConfig;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const authUrl = `${base}/realms/${realm}/protocol/openid-connect/auth?` + new URLSearchParams({
    client_id: clientId, redirect_uri: redirectUri, response_type: "code", scope: "openid",
    code_challenge: challenge, code_challenge_method: "S256",
    state: b64url(randomBytes(8)), nonce: b64url(randomBytes(8)),
  });

  const jar = new Jar();
  const page = await step(jar, authUrl);
  if (page.status !== 200) throw new Error(`Keycloak auth page returned ${page.status}`);
  const html = await page.text();
  const loginAction = formAction(html, "kc-form-login");
  if (!loginAction) throw new Error("Keycloak login form not found");

  let res = await step(jar, loginAction, form({ username, password, credentialId: "" }));
  let code = res.status === 302 ? codeFrom(res) : null;

  if (!code) {
    if (!register) throw new Error(`Login refused for ${username} (status ${res.status})`);
    const link = html.match(/href="(\/realms\/[^"]*login-actions\/registration[^"]*)"/);
    if (!link) throw new Error("Registration link not found (is registration enabled in the realm?)");
    const regPage = await step(jar, base + unescapeHtml(link[1]));
    const regHtml = await regPage.text();
    const regAction = formAction(regHtml, "kc-register-form");
    if (!regAction) throw new Error(`Registration form not found (status ${regPage.status})`);
    res = await step(jar, regAction, form({
      username, password, "password-confirm": password,
      email: `${username}@example.test`, firstName: "QA", lastName: "Throwaway",
    }));
    code = res.status === 302 ? codeFrom(res) : null;
    if (!code) {
      const body = res.status === 200 ? await res.text() : "";
      const msg = (body.match(/class="[^"]*(?:error|alert)[^"]*"[^>]*>([^<]{3,160})</) ?? [])[1];
      throw new Error(`Registration did not complete for ${username} (status ${res.status}${msg ? `: ${msg.trim()}` : ""})`);
    }
  }

  const tokenRes = await fetch(`${base}/realms/${realm}/protocol/openid-connect/token`, form({
    grant_type: "authorization_code", client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier,
  }));
  if (!tokenRes.ok) throw new Error(`Token exchange failed (${tokenRes.status})`);
  const json = await tokenRes.json();
  const subject = JSON.parse(Buffer.from(json.access_token.split(".")[1], "base64url").toString()).sub;
  return { accessToken: json.access_token, subject, expiresAt: Date.now() + (json.expires_in ?? 300) * 1000 };
}

/** A user whose token is re-fetched shortly before it expires. */
export class TestUser {
  constructor(username, password) { this.username = username; this.password = password; this.token = null; this.registered = false; }
  async bearer() {
    if (!this.token || this.token.expiresAt - Date.now() < 60_000) {
      this.token = await obtainToken({ username: this.username, password: this.password, register: !this.registered });
      this.registered = true;
    }
    return this.token.accessToken;
  }
  get subject() { return this.token?.subject ?? null; }
}
