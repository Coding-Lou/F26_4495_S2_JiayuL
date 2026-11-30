// Configuration, Docker Compose access and environment facts. Secrets are read here (server side only)
// and never leave this process: nothing in this module is returned by the HTTP API without going
// through publicConfig().
import { readFileSync, existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import os from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../../..");
export const LAB_DIR = resolve(here, "../..");

export function parseEnvText(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 1) continue;
    const key = line.slice(0, i).trim();
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

function readEnvFile(path) {
  try { return existsSync(path) ? parseEnvText(readFileSync(path, "utf8")) : {}; } catch { return {}; }
}

export function loadConfig(overrides = {}) {
  const demoEnvPath = join(ROOT, "deploy/local-demo/.env.demo");
  const perfEnvPath = join(ROOT, "deploy/perf-lab/.env.perf");
  const demo = readEnvFile(demoEnvPath);
  const perf = readEnvFile(perfEnvPath);
  const e = { ...demo, ...perf, ...process.env };
  const webPort = e.DEMO_WEB_PORT || "3000";
  const kcPort = e.DEMO_KEYCLOAK_PORT || "8181";
  const overlay = join(ROOT, "deploy/perf-lab/docker-compose.perf.yml");
  const composeFiles = [join(ROOT, "deploy/local-demo/docker-compose.demo.yml")];
  if (existsSync(overlay)) composeFiles.push(overlay);
  const cfg = {
    root: ROOT,
    labDir: LAB_DIR,
    uiDir: join(LAB_DIR, "ui"),
    resultsDir: join(LAB_DIR, "results"),
    k6TokenDir: join(LAB_DIR, "results", ".k6"),
    host: e.PERF_LAB_HOST || "127.0.0.1",
    port: Number(e.PERF_LAB_PORT || 8099),
    envFile: demoEnvPath,
    perfEnvFile: existsSync(perfEnvPath) ? perfEnvPath : null,
    composeProject: e.COMPOSE_PROJECT_NAME || "outdoor-demo",
    composeFiles,
    overlayPresent: existsSync(overlay),
    apiBase: `http://localhost:${webPort}`,
    keycloakBase: `http://localhost:${kcPort}`,
    realm: "outdoor-trip",
    activityBase: e.PERF_LAB_ACTIVITY_URL || "http://127.0.0.1:8084",
    faultKey: e.PERF_LAB_KEY || e.ACTIVITY_PERF_LAB_KEY || "",
    prometheusUrl: e.PERF_PROMETHEUS_URL || `http://127.0.0.1:${e.PERF_PROMETHEUS_PORT || 9091}`,
    grafanaUrl: e.PERF_GRAFANA_URL || `http://127.0.0.1:${e.PERF_GRAFANA_PORT || e.GRAFANA_PORT || 3001}`,
    db: "activity_db",
    // secrets: never exposed
    secrets: {
      kcAdmin: e.KEYCLOAK_ADMIN || "",
      kcAdminPassword: e.KEYCLOAK_ADMIN_PASSWORD || "",
      seederSecret: e.DEMO_SEEDER_CLIENT_SECRET || "",
      userPassword: e.DEMO_USER_PASSWORD || "",
      pgUser: e.POSTGRES_USER || "outdoor",
      pgPassword: e.POSTGRES_PASSWORD || "",
    },
    demoEnvPresent: Object.keys(demo).length > 0,
    adminUser: "demo-admin",
    userPrefix: "perf-lab-",
  };
  return Object.assign(cfg, overrides);
}

/** What the browser may see about the configuration. */
export function publicConfig(cfg) {
  return {
    composeProject: cfg.composeProject,
    apiBase: cfg.apiBase,
    keycloakBase: cfg.keycloakBase,
    overlayPresent: cfg.overlayPresent,
    faultSwitchConfigured: Boolean(cfg.faultKey),
    grafanaUrl: cfg.grafanaUrl,
  };
}

export function secretValues(cfg) {
  // Credentials only: user names (admin, the database role) are not secrets and must not be blanked out of ordinary words.
  const s = cfg.secrets;
  return [s.kcAdminPassword, s.seederSecret, s.userPassword, s.pgPassword, cfg.faultKey].filter((v) => typeof v === "string" && v.length >= 6);
}

// ---------------------------------------------------------------- process helpers

/** Runs a command, collecting stdout/stderr. Never throws on a non-zero exit. */
export function exec(cmd, args, { input, timeoutMs = 30_000, env, cwd, signal } = {}) {
  return new Promise((resolveP) => {
    let child;
    try { child = spawn(cmd, args, { env: env ?? process.env, cwd, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (err) { return resolveP({ code: -1, stdout: "", stderr: String(err.message), timedOut: false }); }
    let stdout = "", stderr = "", timedOut = false, done = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
    if (signal) signal.addEventListener("abort", () => { child.kill("SIGTERM"); setTimeout(() => child.kill("SIGKILL"), 3000).unref?.(); }, { once: true });
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    const finish = (code) => { if (done) return; done = true; clearTimeout(timer); resolveP({ code, stdout, stderr, timedOut }); };
    child.on("error", (err) => { stderr += String(err.message); finish(-1); });
    child.on("close", (code) => finish(code ?? -1));
    child.stdin.on("error", () => {});
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

/** Argument list for `docker compose` against the lab's project and files. */
export function composeBase(cfg) {
  const args = ["compose", "--env-file", cfg.envFile];
  // The overlay interpolates PERF_LAB_KEY and friends from .env.perf (git-ignored, created by scripts/perf-lab-up.sh).
  if (cfg.perfEnvFile) args.push("--env-file", cfg.perfEnvFile);
  for (const f of cfg.composeFiles) args.push("-f", f);
  args.push("-p", cfg.composeProject);
  return args;
}

export function compose(cfg, args, opts = {}) {
  return exec("docker", [...composeBase(cfg), ...args], { ...opts, env: { ...process.env, COMPOSE_PROJECT_NAME: cfg.composeProject }, cwd: cfg.root });
}

// ---------------------------------------------------------------- environment facts

let dockerInfoCache = null;
export async function dockerInfo() {
  if (dockerInfoCache && Date.now() - dockerInfoCache.at < 60_000) return dockerInfoCache.value;
  const r = await exec("docker", ["info", "--format", "{{.NCPU}}|{{.MemTotal}}|{{.ServerVersion}}"], { timeoutMs: 8000 });
  let value = { cpus: null, memoryGiB: null, serverVersion: null };
  if (r.code === 0) {
    const [cpus, mem, ver] = r.stdout.trim().split("|");
    value = { cpus: Number(cpus) || null, memoryGiB: mem ? Math.round((Number(mem) / 1073741824) * 10) / 10 : null, serverVersion: ver || null };
  }
  dockerInfoCache = { at: Date.now(), value };
  return value;
}

async function git(cfg, ...args) {
  const r = await exec("git", args, { cwd: cfg.root, timeoutMs: 8000 });
  return r.code === 0 ? r.stdout.trim() : null;
}

export async function gitInfo(cfg) {
  const commit = await git(cfg, "rev-parse", "--short=12", "HEAD");
  const branch = await git(cfg, "rev-parse", "--abbrev-ref", "HEAD");
  const status = await git(cfg, "status", "--porcelain");
  return { commit, branch, dirty: status === null ? null : status.length > 0 };
}

export function appVersion(cfg) {
  try {
    const pom = readFileSync(join(cfg.root, "Project/Backend/activity-service/pom.xml"), "utf8");
    const noParent = pom.replace(/<parent>[\s\S]*?<\/parent>/, "");
    const m = noParent.match(/<version>([^<]+)<\/version>/);
    return m ? m[1] : null;
  } catch { return null; }
}

export async function environmentInfo(cfg) {
  const dk = await dockerInfo();
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    cpu: cpus[0]?.model ?? null,
    cpus: cpus.length,
    memoryGiB: Math.round((os.totalmem() / 1073741824) * 10) / 10,
    node: process.version,
    docker: { cpus: dk.cpus, memoryGiB: dk.memoryGiB },
    composeProject: cfg.composeProject,
    note: "Single-machine Docker Desktop stack; load generator and system under test share the same hardware. Results characterise this laptop, not production scale.",
  };
}

// ---------------------------------------------------------------- service health

async function httpUp(url, timeoutMs = 2500) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return r.status < 500 ? "UP" : "DOWN";
  } catch { return "DOWN"; }
}

// A single failed `docker compose exec` (e.g. while the daemon is busy) is retried once before a service counts as DOWN.
const twice = async (fn) => { try { if (await fn()) return true; } catch { /* retry */ } try { return Boolean(await fn()); } catch { return false; } };

export async function serviceHealth(cfg, { pg, redis }) {
  const [edge, keycloak, activity, prometheus, grafana, pgOk, redisOk] = await Promise.all([
    httpUp(`${cfg.apiBase}/healthz`),
    httpUp(`${cfg.keycloakBase}/realms/${cfg.realm}/.well-known/openid-configuration`),
    httpUp(`${cfg.activityBase}/actuator/health`),
    httpUp(`${cfg.prometheusUrl}/-/ready`, 1500),
    httpUp(`${cfg.grafanaUrl}/api/health`, 1500),
    twice(() => pg.ping()),
    twice(() => redis.ping()),
  ]);
  const edgeStatus = edge;
  return {
    edge: edgeStatus,
    keycloak,
    activity: activity === "UP" ? "UP" : (edgeStatus === "UP" ? "UNKNOWN" : "DOWN"),
    postgres: pgOk ? "UP" : "DOWN",
    redis: redisOk ? "UP" : "DOWN",
    prometheus: prometheus === "UP" ? "UP" : (cfg.overlayPresent ? "DOWN" : "UNKNOWN"),
    grafana: grafana === "UP" ? "UP" : (cfg.overlayPresent ? "DOWN" : "UNKNOWN"),
  };
}

export const sleep = (ms, signal) => new Promise((r) => {
  const t = setTimeout(r, ms);
  if (signal) signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true });
});

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function assertUuid(id) {
  if (typeof id !== "string" || !UUID_RE.test(id)) throw new Error("not a uuid");
  return id;
}
