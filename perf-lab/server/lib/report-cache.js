// Offline HTML report of a cache run (result.cache present). Static markup built here (escaped), no script and no
// network: it opens from disk and keeps every number of the stored result.json.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NA = "N/A";
const f = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? NA : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(d)) : esc(v));
const cell = (v) => `<td>${typeof v === "object" && v !== null ? esc(JSON.stringify(v)) : f(v)}</td>`;

function table(head, rows) {
  return `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")}</table>`;
}

export function renderCacheReport(r) {
  const c = r.cache ?? {}, k = r.kpis ?? {}, env = r.environment ?? {}, st = env.stack ?? {};
  const head = (c.phases ?? []).find((p) => p.label === c.headline) ?? (c.phases ?? [])[0];
  const kp = [["Total reads", k.totalReads], ["Overall hit ratio %", k.hitRatioPct], ["L0 hits", k.l0Hits], ["L1 hits", k.l1Hits], ["L2 hits", k.l2Hits], ["PostgreSQL metadata loads", k.originLoads],
    ["Local single-flight leaders", k.singleFlightLeaders], ["Distributed leaders", k.distributedLeaders], ["Coalesced requests", k.coalescedRequests], ["Lock acquisitions", k.lockAcquisitions], ["Fence rejections", k.fenceRejections], ["Read P95 ms", k.readP95Ms], ["Read P99 ms", k.readP99Ms]];
  const o = [];
  o.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Performance Lab report ${esc(r.scenario?.id)} ${esc(r.runId)}</title><style>
:root{--bg:#0f1419;--panel:#171d24;--ink:#e6edf3;--mute:#8b98a5;--line:#2a343f;--ok:#3fb950;--bad:#f85149;--warn:#d29922;--accent:#58a6ff}*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}.banner{background:#1f2a37;border-bottom:2px solid var(--accent);padding:10px 24px;font-weight:700;letter-spacing:.06em}.banner small{font-weight:400;color:var(--mute);margin-left:12px;letter-spacing:0}
main{max-width:1180px;margin:0 auto;padding:24px}h1{font-size:24px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px;color:var(--mute);text-transform:uppercase;letter-spacing:.08em}.pill{display:inline-block;padding:2px 12px;border-radius:999px;font-weight:700;border:1px solid var(--line)}
.PASS{color:var(--ok);border-color:var(--ok)}.FAIL{color:var(--bad);border-color:var(--bad)}.INCONCLUSIVE,.STOPPED,.BLOCKED,.NOTRUN{color:var(--warn);border-color:var(--warn)}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:10px 12px}.kpi b{display:block;font-size:22px}.kpi span{color:var(--mute);font-size:12px}table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);margin-bottom:6px}
th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);vertical-align:top;font-size:13px}th{color:var(--mute);font-weight:600}ul{margin:6px 0 0 18px;padding:0;color:var(--mute)}.note{color:var(--mute);font-size:13px}.tl li{color:var(--ink)}</style></head><body>`);
  o.push(`<div class="banner">RECORDED TEST RUN<small>run ${esc(r.runId)} · ${esc(r.startedAt)} · commit ${esc(r.git?.commit ?? "unknown")}${r.git?.dirty ? " (working tree had uncommitted changes)" : ""}</small></div><main>`);
  o.push(`<h1>${esc(r.scenario?.id)} · ${esc(r.scenario?.title)}</h1><p><span class="pill ${esc(r.status)}">${esc(r.status)}</span> &nbsp;${esc(r.startedAt)} → ${esc(r.endedAt)} (${f((r.durationMs ?? 0) / 1000)} s)</p><p class="note">${esc(r.summary)}</p>`);
  if (r.blocked) o.push(`<p class="note"><b>Blocked:</b> ${esc(r.blocked.reason)}</p>`);
  o.push(`<h2>Key figures (headline phase: ${esc(c.headline ?? NA)}; measured deltas, not process totals)</h2><div class="grid">${kp.map(([l, v]) => `<div class="kpi"><b>${f(v)}</b><span>${esc(l)}</span></div>`).join("")}</div>`);
  if (head) {
    const d = head.delta;
    o.push(`<h2>Four-layer path, measured in the headline phase</h2>${table(["Layer", "Hits", "Misses", "Other"], [
      ["L0 request scope", d.layers.l0.hit, d.layers.l0.miss, ""], ["L1 Caffeine", d.layers.l1.hit, d.layers.l1.miss, ""], ["L2 Redis", d.layers.l2.hit, d.layers.l2.miss, `errors ${d.layers.l2.error}`],
      ["L3 PostgreSQL (origin loads)", "", "", `metadata ${d.origin.detail}, seat count ${d.origin.seats}, revision ${d.origin.revision}; database group_events table scans ${f(head.dbScans)}`]])}`);
    o.push(`<p class="note">Reads by serving source: ${esc(JSON.stringify(d.reads))}</p>`);
  }
  if ((c.phases ?? []).length) o.push(`<h2>Measured phases</h2>${table(["Phase", "Reads", "L0 hit", "L1 hit", "L2 hit", "Coalesced", "Metadata loads", "Seat loads", "PK scans", "Leaders", "Lock acq.", "Fence rejected", "Requests", "P95 ms", "P99 ms", "5xx/timeouts"],
    c.phases.map((p) => [p.label, p.delta.reads.total, p.delta.layers.l0.hit, p.delta.reads.l1, p.delta.reads.l2, p.delta.reads.coalesced, p.delta.origin.detail, p.delta.origin.seats, p.dbScans, p.delta.singleFlight.localLeaders + p.delta.singleFlight.distributedLeaders, p.delta.lock.acquired, p.delta.fence.rejectedTotal, p.client?.requests, p.client?.latencyMs?.p95, p.client?.latencyMs?.p99, p.client?.infrastructureErrors]))}`);
  if (Array.isArray(c.comparison) && c.comparison.length) {
    const keys = Object.keys(c.comparison[0]).filter((x) => !["byStatus", "note"].includes(x));
    o.push(`<h2>Comparison</h2>${table(keys, c.comparison.map((row) => keys.map((x) => { const v = row[x]; return v && typeof v === "object" && "median" in v ? `${f(v.median)} (${f(v.min)}..${f(v.max)})` : v; })))}`);
    if (c.extra?.improvements) o.push(`<p class="note">Computed from the recorded measurements: ${esc(JSON.stringify(c.extra.improvements))}</p>`);
  }
  if (Array.isArray(c.runs) && c.runs.length) o.push(`<h2>Trials</h2>${table(["Trial", "Variant", "req/s", "P50", "P95", "P99", "Failed", "Metadata loads", "Seat loads", "PK scans", "CPU avg %", "Mem MiB", "Hikari active max"], c.runs.map((t) => [t.trial, t.variant, t.rps, t.p50, t.p95, t.p99, t.failed, t.originDetail, t.originSeats, t.dbScans, t.cpuAvg, t.memMaxMiB, t.hikariActiveMax]))}`);
  if ((c.timeline ?? []).length) o.push(`<h2>Timeline (real timestamps)</h2><ul class="tl">${c.timeline.map((t) => `<li><code>${esc(t.at)}</code> — ${esc(t.label)}</li>`).join("")}</ul>`);
  o.push(`<h2>Invariants</h2>${(r.invariants ?? []).length ? `<table><tr><th>Invariant</th><th>Expected</th><th>Observed</th><th>Result</th><th>Evidence</th></tr>${r.invariants.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.expected)}</td><td>${esc(i.observed)}</td><td><span class="pill ${esc(String(i.result).replace(/ /g, ""))}">${esc(i.result)}</span></td><td>${esc(i.source)}<br><span class="note">${esc(i.at)}</span></td></tr>`).join("")}</table>` : "<p class=\"note\">No invariants were evaluated.</p>"}`);
  o.push(`<h2>Environment</h2>${table(["Item", "Value"], [["OS / arch", `${env.os ?? NA} ${env.arch ?? ""}`], ["CPU", env.cpu], ["CPUs / memory GiB", `${f(env.cpus)} / ${f(env.memoryGiB)}`], ["Docker CPUs / memory GiB", `${f(env.docker?.cpus)} / ${f(env.docker?.memoryGiB)}`], ["Replicas", (c.replicas ?? []).map((x) => `${x.name} ${x.url} ${x.up ? "up" : "down"}`).join("; ")],
    ["Java", st.java], ["JVM options", st.jvmOptions], ["Spring Boot", st.springBoot], ["Caffeine", st.caffeine], ["Lettuce", st.lettuce], ["Micrometer", st.micrometer], ["Redis", st.redis], ["PostgreSQL", st.postgres], ["Image", st.image ? `${st.image.id} built ${st.image.created}` : null], ["Git", `${r.git?.branch} @ ${r.git?.commit}`], ["Note", env.note]])}`);
  o.push(`<h2>Configuration</h2><pre style="background:var(--panel);border:1px solid var(--line);padding:10px;overflow:auto;font-size:12px">${esc(JSON.stringify(r.config, null, 2))}</pre>`);
  if ((r.measurementGaps ?? []).length) o.push(`<h2>Measurement gaps</h2><ul>${r.measurementGaps.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
  o.push(`<h2>Limitations</h2><ul>${(r.limitations ?? []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></main></body></html>`);
  return o.join("");
}
