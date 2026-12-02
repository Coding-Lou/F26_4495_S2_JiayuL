// Read-only container CPU / memory samples (`docker stats --no-stream`) of a fixed list of the stack's services, and the
// host's 1-minute load average. Observation only: no container is touched.
import os from "node:os";
import { exec } from "../env.js";

export const STAT_SERVICES = Object.freeze(["activity-service", "kafka-connect", "kafka", "postgres", "redis", "notification-service"]);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$/;

const UNITS = { b: 1, kb: 1000, mb: 1e6, gb: 1e9, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4 };
/** "328MiB" / "7.748GiB" -> bytes (null when unreadable). Pure; tested. */
export function parseBytes(text) {
  const m = String(text).trim().match(/^([0-9.]+)\s*([A-Za-z]+)$/);
  if (!m) return null;
  const u = UNITS[m[2].toLowerCase()];
  return u ? Math.round(Number(m[1]) * u) : null;
}

/** `name|cpu%|mem usage / limit` lines -> [{ name, cpuPercent, memBytes }]. Pure; tested. */
export function parseStats(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    const f = line.trim().split("|");
    if (f.length < 3 || !NAME_RE.test(f[0])) continue;
    const cpu = Number(f[1].replace("%", ""));
    const mem = parseBytes(f[2].split("/")[0]);
    out.push({ name: f[0], cpuPercent: Number.isFinite(cpu) ? cpu : null, memBytes: mem });
  }
  return out;
}

export function makeHostStats(cfg) {
  let names = null;
  async function containers() {
    if (names) return names;
    const r = await exec("docker", ["ps", "--filter", `label=com.docker.compose.project=${cfg.composeProject}`, "--format", "{{.Names}}|{{.Label \"com.docker.compose.service\"}}"], { timeoutMs: 60_000 });
    names = r.stdout.split("\n").map((l) => l.trim().split("|")).filter((f) => f.length === 2 && STAT_SERVICES.includes(f[1]) && NAME_RE.test(f[0])).map((f) => ({ name: f[0], service: f[1] }));
    return names;
  }
  return {
    /** One sample of every allowlisted service container: { at, load1, rows: [{ name, service, cpuPercent, memBytes }] } or null. */
    async sample(timeoutMs = 30_000) {
      try {
        const list = await containers();
        if (!list.length) return null;
        const r = await exec("docker", ["stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}", ...list.map((c) => c.name)], { timeoutMs });
        if (r.code !== 0) return null;
        const svc = new Map(list.map((c) => [c.name, c.service]));
        return { at: Date.now(), load1: os.loadavg()[0], rows: parseStats(r.stdout).filter((x) => svc.has(x.name)).map((x) => ({ ...x, service: svc.get(x.name) })) };
      } catch { return null; }
    },
    forget() { names = null; },
  };
}

/** Mean of CPU% and of memory per container name over samples: { name: { service, n, cpuMean, cpuMax, memMeanMiB } }. Pure; tested. */
export function summariseStats(samples) {
  const by = new Map();
  for (const s of samples.filter(Boolean)) for (const r of s.rows) {
    if (!by.has(r.name)) by.set(r.name, { service: r.service, cpu: [], mem: [] });
    if (r.cpuPercent !== null) by.get(r.name).cpu.push(r.cpuPercent);
    if (r.memBytes !== null) by.get(r.name).mem.push(r.memBytes);
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const out = {};
  for (const [name, v] of by) out[name] = { service: v.service, n: v.cpu.length, cpuMean: v.cpu.length ? Math.round(mean(v.cpu) * 10) / 10 : null, cpuMax: v.cpu.length ? Math.round(Math.max(...v.cpu) * 10) / 10 : null, memMeanMiB: v.mem.length ? Math.round(mean(v.mem) / 1048576) : null };
  return out;
}
