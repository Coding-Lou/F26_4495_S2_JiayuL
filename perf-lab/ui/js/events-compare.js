/* Comparison view (21.6).
 *  PL.ec.variants(host, comparison)  renders events.comparison: variants side by side plus one small bar chart per metric.
 *  PL.ec.runs(host, ra, rb)          compares two recorded runs of the same experiment (before/after, inbox vs unsafe,
 *                                    relay vs CDC, trigger overhead).
 * Differences are computed ONLY from numbers present on both sides; a missing value gives "not measured", never a delta.
 * A variant flagged unsafeBaseline is always tagged "UNSAFE BASELINE, LAB ONLY". */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc;
  var NM = '<span class="na">not measured</span>';

  function num(v) { return u.isNum(v) ? v : null; }
  function fmt(v) { return u.isNum(v) ? (Number.isInteger(v) ? u.fmtInt(v) : u.fmtNum(v, 2)) : null; }
  function delta(a, b) {
    if (!u.isNum(a) || !u.isNum(b)) return '<span class="na">no difference: a value is not measured</span>';
    var d = b - a, pct = a !== 0 ? " (" + (d >= 0 ? "+" : "") + (Math.round(d / a * 1000) / 10) + " %)" : "";
    return '<span class="mono">' + (d > 0 ? "+" : "") + u.fmtNum(d, Number.isInteger(d) ? 0 : 2) + pct + "</span>";
  }
  function unsafeTag() { return ' <span class="ec-unsafe" title="This variant deliberately omits a safety mechanism. It exists to show what the mechanism prevents.">UNSAFE BASELINE, LAB ONLY</span>'; }

  /* ---- events.comparison ---- */
  function variants(host, c) {
    u.clear(host);
    var vs = c && Array.isArray(c.variants) ? c.variants.filter(function (v) { return v && v.metrics; }) : [];
    if (!vs.length) { host.innerHTML = '<p class="chart-empty">This run carries no comparison (events.comparison is empty).</p>'; return; }
    var keys = []; vs.forEach(function (v) { Object.keys(v.metrics).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); }); });
    var head = "<tr><th scope=\"col\">Metric</th>" + vs.map(function (v) { return '<th scope="col" class="' + (v.unsafeBaseline ? "ec-col-unsafe" : "") + '">' + esc(v.name) + (v.unsafeBaseline ? unsafeTag() : "") + "</th>"; }).join("") + (vs.length > 1 ? "<th scope=\"col\">Difference: " + esc(vs[1].name) + " minus " + esc(vs[0].name) + "</th>" : "") + "</tr>";
    var rows = keys.map(function (k) {
      return "<tr><th scope=\"row\">" + esc(k) + "</th>" + vs.map(function (v) { var x = v.metrics[k]; return '<td class="num mono ' + (v.unsafeBaseline ? "ec-col-unsafe" : "") + '">' + (fmt(x) != null ? esc(fmt(x)) : (x == null ? NM : esc(String(x)))) + "</td>"; }).join("") + (vs.length > 1 ? "<td>" + delta(num(vs[0].metrics[k]), num(vs[1].metrics[k])) + "</td>" : "") + "</tr>";
    }).join("");
    host.innerHTML = (c.title ? "<h3>" + esc(c.title) + "</h3>" : "") + '<div class="table-scroll"><table class="data ec-table"><thead>' + head + "</thead><tbody>" + rows + "</tbody></table></div>" +
      (c.verdictNote ? '<div class="ec-verdict"><b>What the experiment concludes.</b> ' + esc(c.verdictNote) + "</div>" : "") + '<div class="chart-grid ec-bars"></div>';
    var grid = host.querySelector(".ec-bars");
    keys.slice(0, 8).forEach(function (k) {
      var vals = vs.map(function (v) { return num(v.metrics[k]); });
      if (!vals.some(function (x) { return x != null; })) return;
      var card = document.createElement("article"); card.className = "chart-card";
      card.innerHTML = "<h3>" + esc(k) + '</h3><div class="chart-host"></div>'; grid.appendChild(card);
      PL.charts.mount(card.querySelector(".chart-host"), { type: "bar", aria: k + " per variant", categories: vs.map(function (v) { return v.name + (v.unsafeBaseline ? " [UNSAFE]" : ""); }), series: [{ name: k, color: "#6cb6ff", values: vals }], colors: vs.map(function (v) { return v.unsafeBaseline ? "#ff7b72" : "#56d364"; }), unit: "" });
    });
  }

  /* ---- two runs ---- */
  function evOf(r) { return (r && r.events) || {}; }
  function runs(host, ra, rb) {
    u.clear(host);
    var ea = evOf(ra), eb = evOf(rb), o = [];
    function lbl(r, e, t) { return t + ": " + esc((e.variant && e.variant !== "default" ? e.variant : "default") + ", " + (r.runId || "")); }
    o.push('<p class="muted">Differences are computed only from values measured in <b>both</b> runs (B minus A). Where either side is "not measured" there is no difference. Runs on one laptop differ by background load; read configuration and environment before drawing conclusions.</p>');
    o.push('<div class="cmp-head"><div class="panel"><h3>Run A</h3>' + u.badgeHtml(ra.status) + "<p class=\"mono small\">" + lbl(ra, ea, "variant") + "</p></div><div class=\"panel\"><h3>Run B</h3>" + u.badgeHtml(rb.status) + "<p class=\"mono small\">" + lbl(rb, eb, "variant") + "</p></div></div>");
    var K = (PL.evc && PL.evc.KPIS) || [], any = false;
    var kr = K.map(function (d) {
      var a = (ea.kpis || {})[d[0]], b = (eb.kpis || {})[d[0]];
      if (a == null && b == null) return "";
      any = true; return "<tr><th scope=\"row\">" + esc(d[1]) + '</th><td class="num mono">' + (fmt(a) != null ? esc(fmt(a)) : NM) + '</td><td class="num mono">' + (fmt(b) != null ? esc(fmt(b)) : NM) + "</td><td>" + delta(num(a), num(b)) + "</td></tr>";
    }).join("");
    o.push("<h3>Reliability counters</h3>" + (any ? '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Metric</th><th scope="col">Run A</th><th scope="col">Run B</th><th scope="col">B minus A</th></tr></thead><tbody>' + kr + "</tbody></table></div>" : '<p class="chart-empty">Neither run measured any counter.</p>'));
    var L = (PL.evc && PL.evc.LATENCY) || [], lrows = [], bars = [];
    L.forEach(function (d) {
      var a = (ea.latencyMs || {})[d[0]], b = (eb.latencyMs || {})[d[0]];
      if (!a && !b) return;
      ["p50", "p95", "p99", "max"].forEach(function (s) { lrows.push("<tr><th scope=\"row\">" + esc(d[1]) + "</th><td>" + s + '</td><td class="num mono">' + (a && fmt(a[s]) != null ? esc(u.fmtMs(a[s])) : NM) + '</td><td class="num mono">' + (b && fmt(b[s]) != null ? esc(u.fmtMs(b[s])) : NM) + "</td><td>" + delta(a ? num(a[s]) : null, b ? num(b[s]) : null) + "</td></tr>"); });
      bars.push([d[1], a && num(a.p95), b && num(b.p95)]);
    });
    o.push("<h3>Latency (milliseconds)</h3>" + (lrows.length ? '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Interval</th><th scope="col">Statistic</th><th scope="col">Run A</th><th scope="col">Run B</th><th scope="col">B minus A</th></tr></thead><tbody>' + lrows.join("") + "</tbody></table></div>" : '<p class="chart-empty">Neither run measured a latency interval.</p>') + '<div class="chart-card ec-p95" ' + (bars.length ? "" : "hidden") + '><h3>P95 per interval</h3><div class="chart-host"></div></div>');
    var ids = {}; (ra.invariants || []).concat(rb.invariants || []).forEach(function (i) { ids[i.id || i.name] = i.name || i.id; });
    function find(r, k) { return (r.invariants || []).filter(function (i) { return (i.id || i.name) === k; })[0]; }
    var ir = Object.keys(ids).map(function (k) { var ia = find(ra, k), ib = find(rb, k); return "<tr><th scope=\"row\">" + esc(ids[k]) + "</th><td>" + (ia ? u.badgeHtml(ia.result) : NM) + "</td><td>" + (ib ? u.badgeHtml(ib.result) : NM) + "</td><td>" + (ia && ib ? (ia.result === ib.result ? "same" : "<b>changed</b>") : "present in one run only") + "</td></tr>"; }).join("");
    o.push("<h3>Invariant verdicts</h3>" + (ir ? '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Invariant</th><th scope="col">Run A</th><th scope="col">Run B</th><th scope="col">Change</th></tr></thead><tbody>' + ir + "</tbody></table></div>" : '<p class="chart-empty">No invariants were evaluated.</p>'));
    var ck = {}; Object.keys(ra.config || {}).concat(Object.keys(rb.config || {})).forEach(function (k) { ck[k] = 1; });
    var diffs = Object.keys(ck).filter(function (k) { return JSON.stringify((ra.config || {})[k]) !== JSON.stringify((rb.config || {})[k]); });
    o.push("<h3>Configuration differences</h3>" + (diffs.length ? "<ul>" + diffs.map(function (k) { return "<li>" + esc(k + ": " + u.fmtAny((ra.config || {})[k]) + " to " + u.fmtAny((rb.config || {})[k])) + "</li>"; }).join("") + "</ul>" : '<p class="muted">Identical configuration.</p>') + (ea.variant !== eb.variant ? '<p class="muted">Variant: ' + esc(String(ea.variant)) + " to " + esc(String(eb.variant)) + "</p>" : ""));
    var unsafe = [ea, eb].some(function (e) { return e.comparison && (e.comparison.variants || []).some(function (v) { return v.unsafeBaseline; }); });
    if (unsafe) o.push('<p class="muted">One of the runs contains an unsafe baseline variant (tagged in its own comparison).</p>');
    host.innerHTML = o.join("");
    if (bars.length) PL.charts.mount(host.querySelector(".ec-p95 .chart-host"), { type: "bar", aria: "P95 latency per interval, run A and run B", categories: bars.map(function (b) { return b[0]; }), series: [{ name: "Run A", color: "#6cb6ff", values: bars.map(function (b) { return b[1]; }) }, { name: "Run B", color: "#ffb04d", values: bars.map(function (b) { return b[2]; }) }], unit: "ms" });
  }

  PL.ec = { variants: variants, runs: runs };
})();
