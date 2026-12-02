// Allowlisted container control for the fault-injection experiments. ONLY the compose services kafka-connect and
// notification-service of the lab's project, ONLY the actions of the fixed table below, no shell, no arguments from
// the caller beyond (service, action). Never kafka, postgres, redis, keycloak or anything else.
import { exec } from "../env.js";

export const SERVICES = Object.freeze(["kafka-connect", "notification-service"]);
export const ACTION_TABLE = Object.freeze({
  stop: ["stop", "--time", "20"],
  start: ["start"],
  kill: ["kill"],               // SIGKILL (docker default)
  pause: ["pause"],
  unpause: ["unpause"],
});
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

/** The docker argument vector for (service, action, container). Pure; tested. */
export function buildArgs(service, action, container) {
  if (!SERVICES.includes(service)) throw new Error(`compose allowlist: service not allowed: ${String(service).slice(0, 60)}`);
  if (!Object.hasOwn(ACTION_TABLE, action)) throw new Error(`compose allowlist: action not allowed: ${String(action).slice(0, 30)}`);
  if (typeof container !== "string" || !NAME_RE.test(container)) throw new Error("compose allowlist: container name is not valid");
  return [...ACTION_TABLE[action], container];
}

// What Docker says about a container (a fact about the container, never about the application inside).
export const INSPECT_FORMAT = "{{.State.Status}}|{{.State.ExitCode}}|{{.RestartCount}}|{{.State.StartedAt}}|{{.State.FinishedAt}}|{{if .State.Health}}{{.State.Health.Status}}{{end}}|{{.State.OOMKilled}}|{{.State.Running}}|{{.State.Restarting}}";
const dockerMs = (t) => { const ms = Date.parse(t); return Number.isFinite(ms) && ms > 0 ? ms : null; };   // "0001-01-01T00:00:00Z" (never) -> null
/** `docker inspect -f INSPECT_FORMAT` output -> { status, exitCode, restartCount, startedAtMs, finishedAtMs, health, oomKilled, running, restarting }. Pure; tested. */
export function parseInspect(text) {
  const f = String(text).trim().split("|");
  if (f.length < 9) return null;
  return { status: f[0], exitCode: Number(f[1]), restartCount: Number(f[2]), startedAtMs: dockerMs(f[3]), finishedAtMs: dockerMs(f[4]), health: f[5] || null, oomKilled: f[6] === "true", running: f[7] === "true", restarting: f[8] === "true" };
}
/** The argument vector of the READ-ONLY `docker events` query for the `die` events of one allowlisted container. Pure; tested. */
export function buildEventsArgs(service, container, sinceSec, untilSec) {
  if (!SERVICES.includes(service)) throw new Error(`compose allowlist: service not allowed: ${String(service).slice(0, 60)}`);
  if (typeof container !== "string" || !NAME_RE.test(container)) throw new Error("compose allowlist: container name is not valid");
  if (!Number.isInteger(sinceSec) || !Number.isInteger(untilSec) || sinceSec < 1 || untilSec < sinceSec || untilSec - sinceSec > 3600) throw new Error("compose allowlist: the events window must be 1 s to 1 h");
  return ["events", "--since", String(sinceSec), "--until", String(untilSec), "--filter", `container=${container}`, "--filter", "event=die", "--format", "{{.TimeNano}}|{{.Actor.Attributes.exitCode}}"];
}
/** `docker events` lines `timeNano|exitCode` -> [{ atMs, exitCode }]. Pure; tested (nanosecond times exceed 2^53, hence BigInt). */
export function parseDieEvents(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.trim().match(/^(\d{16,20})\|(-?\d+)$/);
    if (m) out.push({ atMs: Number(BigInt(m[1]) / 1_000_000n), exitCode: Number(m[2]) });
  }
  return out;
}

export function makeCompose(cfg) {
  const memo = new Map();
  async function containerOf(service) {
    if (!SERVICES.includes(service)) throw new Error(`compose allowlist: service not allowed: ${String(service).slice(0, 60)}`);
    if (memo.has(service)) return memo.get(service);
    const r = await exec("docker", ["ps", "-a", "--filter", `label=com.docker.compose.project=${cfg.composeProject}`, "--filter", `label=com.docker.compose.service=${service}`, "--format", "{{.Names}}"], { timeoutMs: 180_000 });
    const name = r.stdout.trim().split("\n")[0];
    if (r.code !== 0 || !NAME_RE.test(name ?? "")) throw new Error(`container of ${service} not found`);
    memo.set(service, name);
    return name;
  }
  return {
    async act(service, action) {
      const name = await containerOf(service);
      const args = buildArgs(service, action, name);
      const r = await exec("docker", args, { timeoutMs: 90_000 });
      return { ok: r.code === 0, at: new Date().toISOString(), service, action };
    },
    /** Full container state (exit code, restart count, start / finish times). A fact about the container only. */
    async inspect(service) {
      const name = await containerOf(service);
      const r = await exec("docker", ["inspect", "-f", INSPECT_FORMAT, name], { timeoutMs: 30_000 });
      return r.code === 0 ? parseInspect(r.stdout) : null;
    },
    /** `die` events of the container since `sinceMs` (the daemon's own record of every exit code, including ones a poll missed). */
    async dieEvents(service, sinceMs) {
      const name = await containerOf(service);
      const nowSec = Math.floor(Date.now() / 1000);
      const r = await exec("docker", buildEventsArgs(service, name, Math.max(1, Math.floor(sinceMs / 1000) - 5), Math.max(nowSec + 1, Math.floor(sinceMs / 1000))), { timeoutMs: 90_000 });
      return r.code === 0 ? parseDieEvents(r.stdout).filter((e) => e.atMs >= sinceMs - 5000) : null;
    },
    /** What Docker says (a fact about the container, never a statement about the application inside). */
    async dockerState(service) {
      const name = await containerOf(service);
      const r = await exec("docker", ["inspect", "-f", "{{.State.Status}}|{{.State.Paused}}", name], { timeoutMs: 30_000 });
      if (r.code !== 0) return null;
      const [status, paused] = r.stdout.trim().split("|");
      return { status, paused: paused === "true" };
    },
  };
}
