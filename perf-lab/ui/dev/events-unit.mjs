// Dev-only, no browser: checks the pure parts of the event-driven UI (live adapter, CSV export, tolerance).
//   node perf-lab/ui/dev/events-unit.mjs
import vm from "node:vm";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const UI = join(dirname(fileURLToPath(import.meta.url)), "..");
const win = { console, setInterval: () => 0, clearInterval() {}, setTimeout, Date, JSON, Math, Number, String, Array, Object, Promise };
win.window = win; win.document = { createElement: () => ({}) };
const ctx = vm.createContext(win);
for (const f of ["js/util.js", "js/events-content.js"]) vm.runInContext(readFileSync(join(UI, f), "utf8"), ctx, { filename: f });
win.PL.api = { eventsLive: () => Promise.reject({ status: 404 }) };
win.PL.charts = { colors: {} };
for (const f of ["js/events-live.js", "js/eventsview.js"]) vm.runInContext(readFileSync(join(UI, f), "utf8"), ctx, { filename: f });
const PL = win.PL;

// 1. the orchestrator's live shape: observed values become states, unavailable ones never do
const obs = (value, source) => ({ value, status: "observed", source });
const na = (source, note) => ({ value: null, status: "unavailable", source, note });
const n = PL.evlive.normalize({
  at: "2026-12-01T10:00:00Z",
  kafka: { brokers: obs(1, "kafka-exporter") },
  connect: { reachable: obs(true, "REST"), connectors: { "otc-cache-cdc": obs({ state: "RUNNING", tasks: [{ id: 0, state: "RUNNING" }] }, "Connect REST"), "otc-domain-outbox": na("Connect REST", "did not answer") } },
  slots: { dbz_cache_slot: { active: obs(true, "pg"), lagBytes: obs(300, "pg"), retainedWalBytes: na("pg") }, dbz_outbox_slot: { active: na("pg"), lagBytes: na("pg"), retainedWalBytes: na("pg") } },
  consumerGroups: { "cache-invalidation": obs(0, "prom"), "notification-service": na("prom") },
  notificationService: { listener: na("notification-service lab endpoint", "lab key not configured") },
  outbox: { rows: obs(3, "prom"), oldestAgeSeconds: obs(4.2, "prom") },
  replicas: [{ name: "replica-1", invalidationMode: obs("CDC", "lab"), cdcConsumer: obs({ present: true }, "lab") }, { name: "replica-2", invalidationMode: na("lab"), cdcConsumer: na("lab") }]
});
assert.equal(n.byKey["otc-cache-cdc"].state, "running");
assert.equal(n.byKey["otc-domain-outbox"].state, null, "an unanswered connector is not shown as running");
assert.match(n.byKey["otc-domain-outbox"].reason, /did not answer/);
assert.equal(n.byKey["dbz_cache_slot"].state, "running");
assert.equal(n.byKey["dbz_outbox_slot"].state, null);
assert.equal(n.byKey["notification-service"].state, null);
assert.equal(n.byKey["cdc-consumer"].state, "running");
assert.equal(n.byKey["outbox"].text, "3 rows, 4 s old");
assert.equal(n.byKey["kafka"].state, "running");
// generic shapes and garbage
assert.equal(PL.evlive.normalize({ components: [{ component: "kafka", state: "STOPPED", observedBy: "x" }] }).byKey.kafka.state, "stopped");
assert.equal(PL.evlive.normalize({ components: [{ component: "kafka", available: false }] }).byKey.kafka.state, null);
assert.equal(Object.keys(PL.evlive.normalize(null).byKey).length, 0);

// 2. CSV: nulls stay empty cells, never 0; every fixture exports
const dir = join(UI, "dev/fixtures");
let rows = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
  const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
  const csv = PL.ev.csv(r), lines = csv.trim().split("\r\n");
  assert.equal(lines[0], "runId,experiment,variant,section,name,stat,value,unit,at,source,note");
  assert.ok(lines.length > 1, f);
  rows += lines.length - 1;
  const ev = r.events;
  for (const [k, v] of Object.entries(ev.kpis)) if (v === null) assert.ok(lines.some((l) => l.includes(`,kpi,${k},,,,,,not measured`)), `${f}: null kpi ${k} must be an empty cell with the note`);
  for (const t of ev.trace) for (const s of t.stages) if (s.at === null) assert.ok(lines.some((l) => l.includes(`/${s.stage}`) && l.includes("not measured")), `${f}: unmeasured stage ${s.stage}`);
}
// 3. a result without an events object degrades to a header-only CSV and does not throw
assert.equal(PL.ev.csv({ runId: "x", scenario: { id: "E01" } }).trim().split("\r\n").length, 1);
assert.equal(PL.ev.evOf({ events: "garbage" }), null);
console.log("events-unit ok:", rows, "csv rows over all fixtures");
