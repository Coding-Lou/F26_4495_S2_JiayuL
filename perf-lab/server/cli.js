// Command-line client of the orchestrator API (used by scripts/perf-smoke.sh and scripts/perf-suite.sh).
//   node perf-lab/server/cli.js smoke
//   node perf-lab/server/cli.js suite [--large] [--only S01,S03]
//   node perf-lab/server/cli.js run S02 '{"users":40,"capacity":10}'
//   node perf-lab/server/cli.js events [--only E01,E04] [--repeat 3] [--no-wait]
//                                                           the event-driven experiments (needs scripts/events-up.sh, CDC mode).
//                                                           Before each run it waits (up to 5 minutes) until the host's 1-minute load
//                                                           average is below 8, unless --no-wait; the load is printed and recorded.
//   node perf-lab/server/cli.js cache [--only C01,C06]      the cache experiments C01-C12 (C05, C07, C10, C11 need --instances 2)
// Exit code 0 only when every run ended PASS.
import os from "node:os";
const base = `http://127.0.0.1:${process.env.PERF_LAB_PORT || 8099}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  const res = await fetch(base + path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null) };
}

export async function runOne(scenario, params = {}, { quiet = false } = {}) {
  const s = await api("POST", "/api/runs", { scenario, params });
  if (s.status !== 202) return { scenario, status: `NOT STARTED (HTTP ${s.status})`, summary: JSON.stringify(s.json) };
  const runId = s.json.runId;
  let last = "";
  for (;;) {
    await sleep(1500);
    const r = await api("GET", `/api/runs/${runId}`);
    if (r.status === 200 && !r.json.inProgress) {
      const x = r.json;
      return { scenario, runId, status: x.status, summary: x.summary, seconds: Math.round(x.durationMs / 1000), invariants: x.invariants, blocked: x.blocked?.reason ?? null };
    }
    if (!quiet && r.json?.state && r.json.state !== last) { last = r.json.state; process.stderr.write(`  ${scenario} ${runId}: ${last}\n`); }
    if (r.status === 404) return { scenario, runId, status: "LOST", summary: "run not found" };
  }
}

function table(rows) {
  const line = (a) => `${a[0].padEnd(5)} ${a[1].padEnd(13)} ${a[2].padEnd(30)} ${a[3].padStart(5)}  ${a[4]}`;
  console.log(line(["ID", "STATUS", "RUN", "SEC", "SUMMARY"]));
  for (const r of rows) console.log(line([r.label ?? r.scenario, r.status, r.runId ?? "-", String(r.seconds ?? "-"), (r.summary ?? "").slice(0, 110)]));
}

/** Waits until the 1-minute load average is below the limit (at most 5 minutes) and returns the load seen. */
async function waitUntilCalm(limit = 8, maxMs = 300_000) {
  const t0 = Date.now();
  let load = os.loadavg()[0];
  while (load >= limit && Date.now() - t0 < maxMs) { process.stderr.write(`  host load ${load.toFixed(1)} >= ${limit}: waiting\n`); await sleep(20_000); load = os.loadavg()[0]; }
  if (load >= limit) process.stderr.write(`  host load still ${load.toFixed(1)} after ${Math.round((Date.now() - t0) / 1000)} s: running anyway (the load is recorded in the result)\n`);
  return load;
}

async function batch(items) {
  const rows = [];
  for (const it of items) {
    if (it.beforeRun) await it.beforeRun();
    process.stderr.write(`running ${it.label ?? it.scenario} ...\n`);
    const r = await runOne(it.scenario, it.params);
    r.label = it.label ?? it.scenario;
    rows.push(r);
    if (r.status !== "PASS") for (const i of (r.invariants ?? []).filter((x) => x.result !== "PASS")) process.stderr.write(`    ${i.result} ${i.id}: ${i.observed.slice(0, 160)}\n`);
    if (r.blocked) process.stderr.write(`    BLOCKED: ${r.blocked}\n`);
  }
  console.log("");
  table(rows);
  return rows.every((r) => r.status === "PASS") ? 0 : 1;
}

const [cmd, ...rest] = process.argv.slice(2);
const health = await api("GET", "/api/health").catch(() => null);
if (!health || health.status !== 200) { console.error(`orchestrator not reachable at ${base}`); process.exit(2); }

if (cmd === "smoke") {
  process.exit(await batch([{ scenario: "S01", label: "S01", params: { users: 10, capacity: 20, paceMs: 20 } }, { scenario: "S03", label: "S03", params: { requests: 20, capacity: 10 } }]));
} else if (cmd === "suite") {
  const large = rest.includes("--large");
  const only = (rest[rest.indexOf("--only") + 1] ?? "").split(",").filter(Boolean);
  const plan = [
    { scenario: "S01", params: {} },
    { scenario: "S02", label: "S02", params: { users: 200, capacity: 10 } },
    ...(large ? [{ scenario: "S02", label: "S02-1000", params: { users: 1000, capacity: 100 } }] : []),
    { scenario: "S03", params: {} },
    { scenario: "S04", params: { virtualUsers: 100, events: 2, capacityPerEvent: 100, rampSec: 5, durationSec: 20, arrivalRate: 0 } },
    { scenario: "S05", label: "S05-A", params: { case: "A" } },
    { scenario: "S05", label: "S05-B", params: { case: "B" } },
    { scenario: "S06", params: {} },
    { scenario: "S07", params: {} },
    { scenario: "S08", params: {} },
  ].filter((p) => !only.length || only.includes(p.scenario));
  process.exit(await batch(plan));
} else if (cmd === "cache") {
  const only = (rest[rest.indexOf("--only") + 1] ?? "").split(",").filter(Boolean);
  const plan = [
    { scenario: "C01", params: { events: 10 } },
    { scenario: "C02", label: "C02", params: {} },
    { scenario: "C02", label: "C02-both", params: { reads: 10000, readers: 100, events: 3, instances: 2 } },
    { scenario: "C03", params: {} },
    ...[50, 100, 200, 500].map((n) => ({ scenario: "C04", label: `C04-${n}`, params: { readers: n, instances: 1, variants: "all" } })),
    { scenario: "C04", label: "C04-200x2", params: { readers: 200, instances: 2, variants: "all" } },
    { scenario: "C05", params: {} }, { scenario: "C05", label: "C05-500", params: { readers: 500, events: 1 } },
    { scenario: "C06", params: {} }, { scenario: "C07", params: {} }, { scenario: "C08", params: {} },
    { scenario: "C09", params: {} }, { scenario: "C10", params: {} }, { scenario: "C11", params: {} },
    { scenario: "C12", params: {} }, { scenario: "C12", label: "C12-7000", params: { uniqueIds: 7000, repeats: 20 } },
  ].filter((p) => !only.length || only.includes(p.scenario) || only.includes(p.label));
  process.exit(await batch(plan));
} else if (cmd === "events") {
  const only = rest.includes("--only") ? (rest[rest.indexOf("--only") + 1] ?? "").split(",").filter(Boolean) : [];
  const repeat = rest.includes("--repeat") ? Math.max(1, Math.min(10, Number(rest[rest.indexOf("--repeat") + 1]) || 1)) : 1;
  const wait = !rest.includes("--no-wait");
  // Every experiment of the event-driven group is implemented. E15 recreates the activity-service replicas to switch the invalidation mode
  // (restored to CDC in a finally); E16 and E18 are measurement-heavy; all three run last.
  // The fault-injection experiments (E05-E08, E12, E14, E17) stop or crash components and restore them in a finally; they run
  // last, one after another, never concurrently.
  const base1 = ["E01", "E02", "E03", "E04", "E09", "E10", "E11", "E12", "E13", "E14", "E05", "E06", "E07", "E08", "E17", "E18", "E16", "E15"].filter((id) => !only.length || only.includes(id));
  const plan = base1.flatMap((id) => Array.from({ length: repeat }, (_, i) => ({ scenario: id, label: repeat > 1 ? `${id}#${i + 1}` : id, params: {}, beforeRun: wait ? waitUntilCalm : undefined })));
  process.exit(await batch(plan));
} else if (cmd === "run" && rest[0]) {
  const r = await runOne(rest[0], rest[1] ? JSON.parse(rest[1]) : {});
  table([r]);
  process.exit(r.status === "PASS" ? 0 : 1);
} else {
  console.error("usage: cli.js smoke | suite [--large] [--only S01,S03] | cache [--only C01,C06] | events [--only E01,E04] | run <S01..S08|C01..C12> [paramsJson]");
  process.exit(2);
}
