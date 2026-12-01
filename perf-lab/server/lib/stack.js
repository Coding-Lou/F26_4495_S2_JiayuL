// Versions and topology of the stack under test, recorded with every cache run. Fixed read-only commands only
// (docker compose exec ... --version, docker cp of the application jar to a temp directory, docker image inspect);
// the result is memoised for the life of the process because the stack does not change between runs.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compose, exec } from "./env.js";

let memo = null;

export async function stackInfo(cfg) {
  if (memo && Date.now() - memo.at < 600_000) return memo.value;
  const first = async (args) => { const r = await compose(cfg, args, { timeoutMs: 20_000 }); return r.code === 0 ? (r.stdout + r.stderr).trim() : null; };
  const value = { java: null, caffeine: null, lettuce: null, springBoot: null, micrometer: null, redis: null, postgres: null, image: null, activityContainers: [], jvmOptions: null };
  const java = await first(["exec", "-T", "activity-service", "java", "-version"]);
  if (java) {
    value.java = (java.match(/openjdk version "([^"]+)"/) ?? [])[1] ?? null;
    value.jvmOptions = (java.match(/JAVA_TOOL_OPTIONS: ([^\n]+)/) ?? [])[1] ?? null;
  }
  const redis = await first(["exec", "-T", "redis", "redis-server", "--version"]);
  value.redis = redis ? (redis.match(/v=([0-9.]+)/) ?? [])[1] ?? null : null;
  const pgv = await first(["exec", "-T", "-e", "PGOPTIONS=-c default_transaction_read_only=on", "postgres", "psql", "-U", cfg.secrets.pgUser, "-d", cfg.db, "-Atc", "select version()"]);
  value.postgres = pgv ? (pgv.match(/PostgreSQL ([0-9.]+)/) ?? [])[1] ?? null : null;
  const ps = await exec("docker", ["ps", "--filter", `label=com.docker.compose.project=${cfg.composeProject}`, "--filter", "label=com.docker.compose.service=activity-service", "--format", "{{.Names}}|{{.Ports}}"], { timeoutMs: 8000 });
  if (ps.code === 0) value.activityContainers = ps.stdout.trim().split("\n").filter(Boolean).map((l) => { const [name, ports] = l.split("|"); return { name, ports }; });
  const img = await exec("docker", ["image", "inspect", `outdoor/activity-service:${process.env.IMAGE_TAG || "local"}`, "-f", "{{.Id}}|{{.Created}}"], { timeoutMs: 8000 });
  if (img.code === 0) { const [id, created] = img.stdout.trim().split("|"); value.image = { id: id.slice(0, 19), created }; }
  const container = value.activityContainers[0]?.name;
  if (container) {
    const dir = mkdtempSync(join(tmpdir(), "perflab-jar-"));
    try {
      const cp = await exec("docker", ["cp", `${container}:/app/app.jar`, join(dir, "app.jar")], { timeoutMs: 30_000 });
      if (cp.code === 0) {
        const ls = await exec("unzip", ["-l", join(dir, "app.jar")], { timeoutMs: 20_000 });
        const pick = (re) => (ls.stdout.match(re) ?? [])[1] ?? null;
        value.caffeine = pick(/caffeine-([0-9][0-9A-Za-z.]*)\.jar/);
        value.lettuce = pick(/lettuce-core-([0-9][0-9A-Za-z.]*)\.jar/);
        value.springBoot = pick(/BOOT-INF\/lib\/spring-boot-([0-9][0-9A-Za-z.]*)\.jar/);
        value.micrometer = pick(/micrometer-core-([0-9][0-9A-Za-z.]*)\.jar/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  memo = { at: Date.now(), value };
  return value;
}
