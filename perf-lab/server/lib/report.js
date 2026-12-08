// Self-contained offline HTML report (inline CSS, JS and data; no network, no external assets).
// Banner: RECORDED TEST RUN. The data blob is embedded as JSON and rendered by an inline script, so the file
// stays readable offline. All values come from the sanitised result.json.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

import { renderCacheReport } from "./report-cache.js";
import { renderEventsReport } from "./report-events.js";

export function renderReport(result) {
  if (result?.kind === "events") return renderEventsReport(result);
  if (result?.cache) return renderCacheReport(result);
  const data = JSON.stringify(result).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  const title = `${result.scenario?.id ?? ""} ${result.scenario?.title ?? ""} (${result.runId})`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Performance Lab report ${esc(title)}</title>
<style>
:root{--bg:#0f1419;--panel:#171d24;--ink:#e6edf3;--mute:#8b98a5;--line:#2a343f;--ok:#3fb950;--bad:#f85149;--warn:#d29922;--accent:#58a6ff}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.banner{background:#1f2a37;border-bottom:2px solid var(--accent);padding:10px 24px;font-weight:700;letter-spacing:.06em}
.banner small{font-weight:400;letter-spacing:0;color:var(--mute);margin-left:12px}
main{max-width:1180px;margin:0 auto;padding:24px}h1{font-size:24px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 10px;color:var(--mute);text-transform:uppercase;letter-spacing:.08em}
.pill{display:inline-block;padding:2px 12px;border-radius:999px;font-weight:700;border:1px solid var(--line)}
.PASS{color:var(--ok);border-color:var(--ok)}.FAIL{color:var(--bad);border-color:var(--bad)}.INCONCLUSIVE,.STOPPED,.BLOCKED{color:var(--warn);border-color:var(--warn)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}.kpi{background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:10px 12px}
.kpi b{display:block;font-size:22px}.kpi span{color:var(--mute);font-size:12px}
table{width:100%;border-collapse:collapse;background:var(--panel);border:1px solid var(--line)}th,td{text-align:left;padding:7px 10px;border-bottom:1px solid var(--line);vertical-align:top;font-size:13px}
th{color:var(--mute);font-weight:600}td.r{font-weight:700}ul{margin:6px 0 0 18px;padding:0;color:var(--mute)}svg{width:100%;height:220px;background:var(--panel);border:1px solid var(--line);border-radius:6px}
.legend span{margin-right:16px;font-size:12px}.sw{display:inline-block;width:10px;height:10px;margin-right:5px}pre{background:var(--panel);border:1px solid var(--line);padding:10px;overflow:auto;font-size:12px}
</style></head><body>
<div class="banner">RECORDED TEST RUN<small id="stamp"></small></div>
<main id="app"><noscript>This report needs JavaScript to render; the raw data is embedded below.</noscript></main>
<script id="data" type="application/json">${data}</script>
<script>
(function(){
var R=JSON.parse(document.getElementById('data').textContent);
var E=function(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})};
var NA=function(v,u){return v===null||v===undefined?'N/A':(typeof v==='number'?(Math.round(v*10)/10):v)+(u||'')};
document.getElementById('stamp').textContent=' run '+R.runId+' · '+R.startedAt+' · commit '+((R.git&&R.git.commit)||'unknown')+((R.git&&R.git.dirty)?' (dirty tree)':'');
var k=R.kpis||{},h=R.http||{},l=R.latency||{},env=R.environment||{};
var kp=[['Total requests',k.totalRequests],['Distinct participants',k.distinctParticipants],['Capacity',k.capacity],['Accepted admissions',k.acceptedAdmissions],['Confirmed',k.confirmed],['Rejected (409)',k.rejected],['Duplicate requests',k.duplicateRequests],['Duplicate active records',k.duplicateActiveRecords],['Oversold',k.oversold],['Remaining inventory',k.remainingInventory],['Pending',k.pending],['Compensations',k.compensations],['Throughput req/s (avg)',k.throughputRps],['Admission P95 ms',k.p95AdmissionMs],['Admission P99 ms',k.p99AdmissionMs],['Fulfilment P95 ms',k.p95FulfillmentMs]];
var out='<h1>'+E(R.scenario.id)+' · '+E(R.scenario.title)+'</h1><p><span class="pill '+E(R.status)+'">'+E(R.status)+'</span> &nbsp;'+E(R.startedAt)+' → '+E(R.endedAt)+' ('+NA(R.durationMs/1000,' s')+')</p>';
out+='<h2>Key figures</h2><div class="grid">'+kp.map(function(x){return '<div class="kpi"><b>'+E(NA(x[1]))+'</b><span>'+E(x[0])+'</span></div>'}).join('')+'</div>';
out+='<h2>Invariants</h2><table><tr><th>Invariant</th><th>Expected</th><th>Observed</th><th>Result</th><th>Evidence</th></tr>'+(R.invariants||[]).map(function(i){return '<tr><td>'+E(i.name)+'</td><td>'+E(i.expected)+'</td><td>'+E(i.observed)+'</td><td class="r '+E(i.result)+'">'+E(i.result)+'</td><td>'+E(i.source)+'<br><span style="color:var(--mute)">'+E(i.at)+'</span></td></tr>'}).join('')+'</table>';
out+='<h2>Time series (real samples)</h2><div id="chart"></div>';
out+='<h2>HTTP outcomes</h2><table><tr><th>By status</th><td>'+E(JSON.stringify(h.byStatus||{}))+'</td></tr><tr><th>Business rejections</th><td>'+E(JSON.stringify(h.businessRejections||{}))+'</td></tr><tr><th>Infrastructure errors</th><td>'+E(NA(h.infrastructureErrors))+'</td></tr><tr><th>Observed concurrency</th><td>'+E(h.observedConcurrency?('peak in-flight '+h.observedConcurrency.peakInFlight+', release spread '+NA(h.observedConcurrency.burstSpreadMs,' ms')):'N/A')+'</td></tr></table>';
out+='<h2>Latency</h2><table><tr><th></th><th>P50</th><th>P95</th><th>P99</th><th>Max</th></tr>';
[['Admission (ms)',l.admissionMs],['Fulfilment (ms)',l.fulfillmentMs]].forEach(function(r){var v=r[1];out+='<tr><td>'+r[0]+'</td>'+(v?['p50','p95','p99','max'].map(function(q){return '<td>'+E(NA(v[q]))+'</td>'}).join(''):'<td colspan="4">N/A (not measured)</td>')+'</tr>'});
out+='</table>';
if(R.recovery){var rc=R.recovery;out+='<h2>Recovery</h2><table>'+['type','acceptedBefore','unreadLag','pendingEntries','reclaimed','recoveryMs'].map(function(q){return '<tr><th>'+q+'</th><td>'+E(NA(rc[q]))+'</td></tr>'}).join('')+'</table><ul>'+(rc.timeline||[]).map(function(t){return '<li>'+NA(t.t/1000,' s')+' — '+E(t.event)+'</li>'}).join('')+'</ul>'}
out+='<h2>Events</h2><table><tr><th>Label</th><th>Capacity</th><th>Initial</th><th>Final</th></tr>'+(R.events||[]).map(function(e){return '<tr><td>'+E(e.label)+'</td><td>'+E(e.capacity)+'</td><td>'+E(JSON.stringify(e.initial))+'</td><td>'+E(JSON.stringify(e.final))+'</td></tr>'}).join('')+'</table>';
out+='<h2>Environment</h2><table>'+[['OS',env.os],['Arch',env.arch],['CPU',env.cpu],['CPUs',env.cpus],['Memory GiB',env.memoryGiB],['Node',env.node],['Docker CPUs',env.docker&&env.docker.cpus],['Docker memory GiB',env.docker&&env.docker.memoryGiB],['Compose project',env.composeProject],['App version',R.app&&R.app.version],['Git',(R.git&&R.git.branch)+' @ '+(R.git&&R.git.commit)],['Note',env.note]].map(function(x){return '<tr><th>'+x[0]+'</th><td>'+E(NA(x[1]))+'</td></tr>'}).join('')+'</table>';
out+='<h2>Configuration</h2><pre>'+E(JSON.stringify(R.config,null,2))+'</pre>';
out+='<h2>Limitations</h2><ul>'+(R.limitations||[]).map(function(x){return '<li>'+E(x)+'</li>'}).join('')+'</ul>';
document.getElementById('app').innerHTML=out;
// inline SVG chart
var S=R.samples||[];var el=document.getElementById('chart');
if(!S.length){el.innerHTML='<p style="color:var(--mute)">No samples were collected (N/A).</p>';return}
var series=[['Redis seats remaining',function(s){return s.redis&&s.redis.seats},'#58a6ff'],['PG confirmed',function(s){return s.pg&&s.pg.confirmed},'#3fb950'],['Stream pending',function(s){return s.redis&&s.redis.streamPending},'#d29922'],['Stream lag',function(s){return s.redis&&s.redis.streamLag},'#f85149']];
var W=1000,Hh=220,P=36,tmax=Math.max.apply(null,S.map(function(s){return s.t}))||1;var vmax=1;
series.forEach(function(sr){S.forEach(function(s){var v=sr[1](s);if(typeof v==='number'&&v>vmax)vmax=v})});
var g='<svg viewBox="0 0 '+W+' '+Hh+'" role="img" aria-label="time series"><line x1="'+P+'" y1="'+(Hh-24)+'" x2="'+(W-8)+'" y2="'+(Hh-24)+'" stroke="#2a343f"/><text x="'+P+'" y="14" fill="#8b98a5" font-size="11">max '+vmax+'</text><text x="'+(W-60)+'" y="'+(Hh-8)+'" fill="#8b98a5" font-size="11">'+Math.round(tmax/1000)+' s</text>';
series.forEach(function(sr){var d='';S.forEach(function(s){var v=sr[1](s);if(typeof v!=='number')return;var x=P+(s.t/tmax)*(W-P-12),y=(Hh-24)-(v/vmax)*(Hh-44);d+=(d?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)});if(d)g+='<path d="'+d+'" fill="none" stroke="'+sr[2]+'" stroke-width="2"/>'});
g+='</svg><div class="legend">'+series.map(function(sr){return '<span><i class="sw" style="background:'+sr[2]+'"></i>'+sr[0]+'</span>'}).join('')+'</div>';
el.innerHTML=g;
})();
</script></body></html>`;
}
