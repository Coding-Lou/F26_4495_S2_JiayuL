// Offline HTML report of an event-driven experiment (result.kind === "events"). Static markup built here (escaped), no
// script and no network: it opens from disk and keeps every number of the stored result.json. A missing value is
// shown as "not measured", never as zero.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NA = "not measured";
const f = (v) => (v === null || v === undefined || Number.isNaN(v) ? NA : typeof v === "number" ? (Number.isInteger(v) ? String(v) : v.toFixed(1)) : esc(v));
const table = (head, rows) => `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${typeof c === "object" && c !== null ? esc(JSON.stringify(c)) : f(c)}</td>`).join("")}</tr>`).join("")}</table>`;

export function renderEventsReport(r) {
  const e = r.events ?? {}, env = r.environment ?? {};
  const o = [];
  o.push(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Performance Lab report ${esc(r.scenario?.id)} ${esc(r.runId)}</title><style>
:root{--bg:#0f1419;--panel:#171d24;--ink:#e6edf3;--mute:#8b98a5;--line:#2a343f;--ok:#3fb950;--bad:#f85149;--warn:#d29922;--accent:#58a6ff}*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}.banner{background:#1f2a37;border-bottom:2px solid var(--accent);padding:10px 24px;font-weight:700;letter-spacing:.06em}.banner small{font-weight:400;color:var(--mute);margin-left:12px;letter-spacing:0}
main{max-width:1180px;margin:0 auto;padding:24px}h1{font-size:24px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px;color:var(--mute);text-transform:uppercase;letter-spacing:.08em}.pill{display:inline-block;padding:2px 12px;border-radius:999px;font-weight:700;border:1px solid var(--line)}
.PASS{color:var(--ok);border-color:var(--ok)}.FAIL{color:var(--bad);border-color:var(--bad)}.INCONCLUSIVE,.STOPPED,.BLOCKED,.NOTRUN{color:var(--warn);border-color:var(--warn)}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:10px}
.kpi{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:10px 12px}.kpi b{display:block;font-size:22px}.kpi span{color:var(--mute);font-size:12px}table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line);margin-bottom:6px}
th,td{text-align:left;padding:6px 10px;border-bottom:1px solid var(--line);vertical-align:top;font-size:13px}th{color:var(--mute);font-weight:600}ul{margin:6px 0 0 18px;padding:0;color:var(--mute)}.note{color:var(--mute);font-size:13px}.tl li{color:var(--ink)}</style></head><body>`);
  o.push(`<div class="banner">RECORDED TEST RUN<small>run ${esc(r.runId)} · ${esc(r.startedAt)} · commit ${esc(r.git?.commit ?? "unknown")}${r.git?.dirty ? " (working tree had uncommitted changes)" : ""}</small></div><main>`);
  o.push(`<h1>${esc(r.scenario?.id)} · ${esc(r.scenario?.title)}</h1><p><span class="pill ${esc(String(r.status).replace(/ /g, ""))}">${esc(r.status)}</span> &nbsp;${esc(r.startedAt)} → ${esc(r.endedAt)} (${f((r.durationMs ?? 0) / 1000)} s)</p><p class="note">${esc(r.summary)}</p>`);
  if (r.blocked) o.push(`<p class="note"><b>${r.status === "NOT RUN" ? "Not run" : "Blocked"}:</b> ${esc(r.blocked.reason)}</p>`);
  o.push(`<p class="note">Pipelines: ${esc((e.pipelines ?? []).join(", "))} · components: ${esc((e.architectureHighlight ?? []).join(" → "))} · variant: ${esc(e.variant)}</p>`);
  const k = e.kpis ?? {};
  o.push(`<h2>Key figures (counts kept separate; not measured = no value)</h2><div class="grid">${Object.entries(k).map(([n, v]) => `<div class="kpi"><b>${f(v)}</b><span>${esc(n)}</span></div>`).join("")}</div>`);
  const l = e.latencyMs ?? {};
  o.push(`<h2>Latency (ms)</h2>${table(["Interval", "n", "p50", "p95", "p99", "max"], Object.entries(l).filter(([n]) => n !== "semantics").map(([n, v]) => [n, v?.n, v?.p50, v?.p95, v?.p99, v?.max]))}<p class="note">${esc(l.semantics)}</p>`);
  if ((e.expectedVsObserved ?? []).length) o.push(`<h2>Expected versus observed</h2>${table(["Check", "Expected", "Observed"], e.expectedVsObserved.map((x) => [x.id, x.expected, x.observed]))}`);
  o.push(`<h2>Invariants</h2>${(r.invariants ?? []).length ? `<table><tr><th>Invariant</th><th>Expected</th><th>Observed</th><th>Result</th><th>Evidence</th></tr>${r.invariants.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.expected)}</td><td>${esc(i.observed)}</td><td><span class="pill ${esc(String(i.result).replace(/ /g, ""))}">${esc(i.result)}</span></td><td>${esc(i.source)}<br><span class="note">${esc(i.at)}</span></td></tr>`).join("")}</table>` : "<p class=\"note\">No invariants were evaluated.</p>"}`);
  for (const t of e.trace ?? []) o.push(`<h2>Trace: ${esc(t.label)}</h2><p class="note">${esc(t.notes)} ${t.eventId ? `· id ${esc(t.eventId)}` : ""}</p>${table(["Stage", "At", "Source", "Note"], (t.stages ?? []).map((s) => [`${s.stage}${s.replica ? ` (${s.replica})` : ""}`, s.at ?? NA, s.source, s.note]))}`);
  if (e.observationWindow) o.push(`<h2>Observation window</h2><p class="note">${esc(e.observationWindow.seconds)} s: ${esc(e.observationWindow.reason)}</p>`);
  if ((e.faultInjection ?? []).length) o.push(`<h2>Fault injection</h2>${table(["Component", "Action", "At", "Mechanism", "Recovered"], e.faultInjection.map((x) => [x.component, x.action, x.at, x.mechanism, x.recoveredAt]))}`);
  if ((r.timeline ?? []).length) o.push(`<h2>Timeline (real timestamps)</h2><ul class="tl">${r.timeline.map((t) => `<li><code>${esc(t.at)}</code> — ${esc(t.label)}</li>`).join("")}</ul>`);
  if ((e.notes ?? []).length) o.push(`<h2>Notes</h2><ul>${e.notes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
  o.push(`<h2>Environment</h2>${table(["Item", "Value"], [["OS / arch", `${env.os ?? NA} ${env.arch ?? ""}`], ["CPU", env.cpu], ["Docker CPUs / memory GiB", `${f(env.docker?.cpus)} / ${f(env.docker?.memoryGiB)}`], ["Git", `${r.git?.branch} @ ${r.git?.commit}`], ["Note", env.note]])}`);
  o.push(`<h2>Configuration</h2><pre style="background:var(--panel);border:1px solid var(--line);padding:10px;overflow:auto;font-size:12px">${esc(JSON.stringify(r.config, null, 2))}</pre>`);
  if ((r.measurementGaps ?? []).length) o.push(`<h2>Measurement gaps</h2><ul>${r.measurementGaps.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
  o.push(`<h2>Limitations</h2><ul>${(r.limitations ?? []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul></main></body></html>`);
  return o.join("");
}
