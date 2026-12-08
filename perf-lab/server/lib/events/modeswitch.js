// The one container operation outside the fault allowlist, used ONLY by experiment E15: recreate the two activity-service
// replicas with a different cache invalidation mode (OUTBOX_RELAY | CDC) by running the stack's own Compose command with
// the environment variable that scripts/events-up.sh documents. Fixed argument list, fixed service, two allowed values;
// nothing else about the stack is touched (--no-deps: no other service is recreated or restarted). The Compose config
// hash for mode CDC equals the hash of the running replicas, so switching back reproduces the original configuration.
import { join } from "node:path";
import { existsSync } from "node:fs";
import { exec } from "../env.js";

export const MODES = Object.freeze(["OUTBOX_RELAY", "CDC"]);
export const REPLICAS = 2;
const WAIT_TIMEOUT_SEC = 300;

/** The `docker compose` argument vector (after the program name) for a mode. Pure; tested. */
export function buildSwitchArgs(root, mode, replicas = REPLICAS, { files = {} } = {}) {
  if (!MODES.includes(mode)) throw new Error(`mode switch allowlist: mode not allowed: ${String(mode).slice(0, 30)}`);
  if (replicas !== REPLICAS) throw new Error("mode switch allowlist: exactly two replicas");
  const demo = files.demo ?? join(root, "deploy/local-demo"), perf = files.perf ?? join(root, "deploy/perf-lab"), ev = files.ev ?? join(root, "deploy/event-driven");
  return [
    "compose", "--env-file", join(demo, ".env.demo"), "--env-file", join(perf, ".env.perf"), "--env-file", join(ev, ".env.events"),
    "-f", join(demo, "docker-compose.demo.yml"), "-f", join(perf, "docker-compose.perf.yml"), "-f", join(ev, "docker-compose.events.yml"),
    "--profile", "monitoring", "up", "-d", "--no-deps", "--wait", "--wait-timeout", String(WAIT_TIMEOUT_SEC), "--scale", `activity-service=${replicas}`, "activity-service",
  ];
}

export const envFilesPresent = (root) => ["deploy/local-demo/.env.demo", "deploy/perf-lab/.env.perf", "deploy/event-driven/.env.events"].every((f) => existsSync(join(root, f)));

export function makeModeSwitch(cfg) {
  return {
    available: () => envFilesPresent(cfg.root),
    /** Recreates both replicas in `mode` and waits for Compose's health wait. Returns { ok, ms, tail } (tail = last output lines, no secrets are printed by Compose). */
    async switchTo(mode) {
      const args = buildSwitchArgs(cfg.root, mode);
      const t0 = Date.now();
      const r = await exec("docker", args, { timeoutMs: (WAIT_TIMEOUT_SEC + 60) * 1000, env: { ...process.env, ACTIVITY_READ_CACHE_INVALIDATION_MODE: mode, COMPOSE_PROJECT_NAME: cfg.composeProject }, cwd: cfg.root });   // no abort signal: a started recreate always runs to its end
      const tail = `${r.stdout}\n${r.stderr}`.trim().split("\n").slice(-6).join(" | ").slice(0, 400);
      return { ok: r.code === 0, ms: Date.now() - t0, tail };
    },
  };
}
