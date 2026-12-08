/* Result view of the event-driven experiments (E01-E18): same contract as PL.rv.create / PL.cv.create
 *   var view = PL.ev.create(rootEl, { scenarioId, meta });  view.update(model, {force}); view.updateLive(model);
 * Renders result.events (docs/performance-lab/EVENTS_RESULT_SCHEMA.md). A missing or null value is "not measured",
 * never 0. FAIL, INCONCLUSIVE and BLOCKED are shown in a prominent verdict callout, never behind a filter. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc, NM = "not measured";
  function nm() { return '<span class="na">' + NM + "</span>"; }
  function evOf(r) { return (r && r.events && typeof r.events === "object") ? r.events : null; }

  /* ---------- CSV (client-side). Columns documented in docs/performance-lab/EVENTS_UI.md ---------- */
  function csvCell(v) { var s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function csv(r) {
    var ev = evOf(r) || {}, rows = [["runId", "experiment", "variant", "section", "name", "stat", "value", "unit", "at", "source", "note"]];
    function add(sec, name, stat, val, unit, at, src, note) { rows.push([r.runId, ev.experiment || (r.scenario && r.scenario.id), ev.variant, sec, name, stat, val, unit, at, src, note]); }
    Object.keys(ev.kpis || {}).forEach(function (k) { var v = ev.kpis[k]; add("kpi", k, "", u.isNum(v) ? v : "", "", "", "", u.isNum(v) ? "" : NM); });
    Object.keys(ev.latencyMs || {}).forEach(function (k) {
      if (k === "semantics") return; var l = ev.latencyMs[k];
      if (!l) { add("latency", k, "", "", "ms", "", "", NM); return; }
      ["n", "p50", "p95", "p99", "max"].forEach(function (s) { add("latency", k, s, u.isNum(l[s]) ? l[s] : "", s === "n" ? "count" : "ms", "", "", u.isNum(l[s]) ? "" : NM); });
    });
    (ev.trace || []).forEach(function (t) {
      (t.stages || []).forEach(function (s) { add("trace", (t.label || t.eventId || "event") + "/" + s.stage + (s.replica ? "/" + s.replica : ""), "at", s.at || "", "", s.at || "", s.source || "", s.at ? (s.note || "") : (NM + (s.note ? ": " + s.note : ""))); });
    });
    return rows.map(function (x) { return x.map(csvCell).join(","); }).join("\r\n") + "\r\n";
  }

  /* ---------- sections ---------- */
  function provenance(m, r) {
    var cls, text;
    if (r && r.fixture === true) { cls = "fixture"; text = "<b>ILLUSTRATIVE FIXTURE, NOT A RECORDED RUN.</b> Every number, timestamp and verdict below was invented by hand to exercise the UI. Nothing was measured."; }
    else if (m.live === false) { cls = "recorded"; text = "<b>RECORDED RUN, NOT LIVE.</b> Every figure below was measured when this run executed (date, commit and environment are in the banner and in the evidence section)."; }
    else if (m.running) { cls = "live"; text = "<b>LIVE.</b> The run is executing. Counters and observed component states below are what the orchestrator has seen so far; the verdict appears after verification."; }
    else if (r) { cls = "measured"; text = "<b>MEASURED.</b> The result of the run that just finished, stored in perf-lab/results."; }
    else { cls = ""; text = "<b>NOT RUN YET.</b> Nothing is shown as measured. Expected invariants and declared faults come from the experiment's descriptor."; }
    return '<div class="cv-prov ' + cls + '" role="note">' + text + "</div>";
  }

  function verdict(m, r) {
    if (!r) return "";
    var st = r.status, ev = evOf(r), inv = r.invariants || [], bad = inv.filter(function (i) { return i.result === "FAIL"; }), inc = inv.filter(function (i) { return i.result === "INCONCLUSIVE"; });
    var cls = st === "PASS" ? "pass" : st === "FAIL" ? "fail" : st === "BLOCKED" ? "blocked" : st === "STOPPED" ? "stop" : "inc";
    var lines = [];
    if (r.blocked) lines.push("<b>Run blocked:</b> " + esc(u.fmtAny(r.blocked.reason || r.blocked)));
    if (bad.length) lines.push("<b>" + bad.length + " invariant(s) failed:</b> " + bad.map(function (i) { return esc(i.name || i.id) + " (expected " + esc(u.fmtAny(i.expected)) + ", observed " + esc(u.fmtAny(i.observed)) + ")"; }).join("; "));
    if (inc.length) lines.push("<b>" + inc.length + " invariant(s) inconclusive:</b> " + inc.map(function (i) { return esc(i.name || i.id); }).join("; "));
    var gaps = r.measurementGaps || [];
    if (gaps.length) lines.push("<b>Measurements that could not be collected:</b><ul>" + gaps.map(function (g) { return "<li>" + esc(u.redact(g)) + "</li>"; }).join("") + "</ul>");
    if (!ev) lines.push("This result has no <code>events</code> object, so the sections below show \"" + NM + "\".");
    var headline = st === "PASS" ? "Consistency verdict: every evaluated invariant passed." : st === "FAIL" ? "Consistency verdict: FAIL. The system violated an invariant in this run." : st === "INCONCLUSIVE" ? "Consistency verdict: INCONCLUSIVE. This run does not prove correctness; it is not a pass." : st === "BLOCKED" ? "Consistency verdict: BLOCKED. The experiment could not run." : "Run status: " + esc(st);
    return '<section class="ev-verdict ' + cls + '" aria-labelledby="ev-verdict-h"><h2 id="ev-verdict-h">' + u.badgeHtml(st).replace(/^<span /, "<span ") + " " + esc(headline) + "</h2>" + lines.map(function (x) { return '<div class="ev-vline">' + x + "</div>"; }).join("") + (r.summary ? '<p class="muted">' + esc(r.summary) + "</p>" : "") + "</section>";
  }

  function kpiCards(k, running, live) {
    k = k || {};
    return (PL.evc.KPIS).map(function (d) {
      var v = u.isNum(k[d[0]]) ? k[d[0]] : (running && live && u.isNum(live[d[0]]) ? live[d[0]] : null), bad = false, good = false, note = "";
      if (d[3] === "zero-good" && v != null) { bad = v > 0; good = v === 0; }
      if (d[0] === "businessEffects" && u.isNum(v) && u.isNum(k.uniqueLogicalEvents)) { bad = v > k.uniqueLogicalEvents; good = v === k.uniqueLogicalEvents; note = bad ? "more effects than unique events" : ""; }
      return '<div class="kpi' + (v == null ? " kpi-na" : "") + (bad ? " kpi-bad" : "") + (good ? " kpi-good" : "") + '" title="' + esc(d[2]) + '"><div class="kpi-label">' + esc(d[1]) + '</div><div class="kpi-value">' + (v == null ? NM : esc(Number.isInteger(v) ? u.fmtInt(v) : u.fmtNum(v, 1))) + (bad ? '<span class="kpi-flag" aria-label="violated">&#10007;</span>' : good ? '<span class="kpi-flag ok" aria-label="as expected">&#10003;</span>' : "") + "</div>" + (note ? '<div class="small err">' + esc(note) + "</div>" : "") + "</div>";
    }).join("");
  }

  function invariantTable(r, meta, running) {
    var rows = r && r.invariants && r.invariants.length ? r.invariants : ((meta && meta.invariants) || []).map(function (i) { return { id: i.id, name: i.name, expected: i.expected, observed: null, result: running ? "PENDING" : "NOT RUN", source: null, at: null }; });
    if (!rows.length) return '<p class="chart-empty">' + (r ? "No invariants were evaluated in this run." : "No invariant definitions available.") + "</p>";
    var cnt = { PASS: 0, FAIL: 0, INCONCLUSIVE: 0 }; rows.forEach(function (x) { if (cnt[x.result] != null) cnt[x.result]++; });
    return (r ? '<div class="inv-summary">' + rows.length + " invariants: " + cnt.PASS + " PASS, " + cnt.FAIL + " FAIL, " + cnt.INCONCLUSIVE + " INCONCLUSIVE</div>" : '<p class="muted">Expected invariants; they are evaluated after a run. Until then they are not passed.</p>') +
      '<div class="table-scroll"><table class="inv-table"><thead><tr><th scope="col">Invariant</th><th scope="col">Expected</th><th scope="col">Observed</th><th scope="col">Result</th><th scope="col">Evidence source</th><th scope="col">Verified at</th></tr></thead><tbody>' +
      rows.map(function (x) { return '<tr class="inv-' + esc(String(x.result).toLowerCase().replace(/ /g, "")) + '"><th scope="row">' + esc(x.name || x.id) + "</th><td>" + esc(u.fmtAny(x.expected)) + '</td><td class="obs">' + (x.observed == null ? nm() : esc(u.fmtAny(x.observed))) + "</td><td>" + u.badgeHtml(x.result) + "</td><td>" + (x.source ? esc(x.source) : nm()) + '</td><td class="mono">' + (x.at ? esc(u.fmtTime(x.at)) : nm()) + "</td></tr>"; }).join("") + "</tbody></table></div>";
  }

  function latencyTable(ev) {
    var L = ev && ev.latencyMs; if (!L) return '<p class="chart-empty">No latency was measured in this run.</p>';
    var rows = PL.evc.LATENCY.map(function (d) {
      var x = L[d[0]];
      return "<tr><th scope=\"row\">" + esc(d[1]) + "</th>" + (x ? '<td class="num mono">' + esc(u.fmtInt(x.n)) + "</td>" + ["p50", "p95", "p99", "max"].map(function (s) { return '<td class="num mono">' + (u.isNum(x[s]) ? esc(u.fmtMs(x[s])) : nm()) + "</td>"; }).join("") : '<td colspan="5">' + nm() + "</td>") + "</tr>";
    }).join("");
    return '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Interval</th><th scope="col">Samples</th><th scope="col">P50</th><th scope="col">P95</th><th scope="col">P99</th><th scope="col">Max</th></tr></thead><tbody>' + rows + "</tbody></table></div>" + (L.semantics ? '<p class="muted small"><b>What these intervals mean.</b> ' + esc(L.semantics) + "</p>" : '<p class="muted small">No statement of the timestamps that bound each interval was recorded.</p>');
  }

  function expectedTable(ev) {
    var x = ev && ev.expectedVsObserved; if (!x || !x.length) return '<p class="chart-empty">No expected-versus-observed pairs were recorded.</p>';
    return '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Check</th><th scope="col">Expected (from the design)</th><th scope="col">Observed (measured)</th></tr></thead><tbody>' + x.map(function (e) { return "<tr><th scope=\"row\">" + esc(e.id) + "</th><td>" + esc(u.fmtAny(e.expected)) + '</td><td class="obs">' + (e.observed == null ? nm() : esc(u.fmtAny(e.observed))) + "</td></tr>"; }).join("") + "</tbody></table></div>";
  }

  function kvt(rows) { return '<table class="kv"><tbody>' + rows.filter(function (r) { return r && r[1] != null && r[1] !== ""; }).map(function (r) { return "<tr><th scope=\"row\">" + esc(r[0]) + "</th><td>" + esc(u.fmtAny(r[1])) + "</td></tr>"; }).join("") + "</tbody></table>"; }
  function objRows(o) { return Object.keys(o || {}).map(function (k) { return [k, o[k]]; }); }
  function list(a) { return "<ul>" + (a || []).map(function (i) { return "<li>" + esc(i) + "</li>"; }).join("") + "</ul>"; }

  function evidence(m, r, ev) {
    if (!r) return '<p class="muted">' + (m.running ? "Evidence is assembled when the run ends." : "No run loaded.") + "</p>";
    var o = ['<div class="ev-grid">'];
    o.push('<div class="ev-box"><h3>Run</h3>' + kvt([["Run id", r.runId], ["Experiment", r.scenario && (r.scenario.id + " " + (r.scenario.title || ""))], ["Variant", ev && ev.variant], ["Status", r.status], ["Started", u.fmtTime(r.startedAt)], ["Duration", u.fmtDuration(r.durationMs)], ["Git commit", r.git && r.git.commit], ["Git branch", r.git && r.git.branch]]) + "</div>");
    o.push('<div class="ev-box"><h3>Environment</h3>' + kvt(objRows(r.environment).filter(function (x) { return typeof x[1] !== "object"; })) + "</div>");
    o.push('<div class="ev-box"><h3>Configuration</h3>' + kvt(objRows(r.config)) + "</div>");
    if (ev && ev.observationWindow) o.push('<div class="ev-box"><h3>Observation window</h3>' + kvt([["Seconds", ev.observationWindow.seconds], ["Why", ev.observationWindow.reason]]) + "</div>");
    o.push("</div>");
    if (ev && ev.notes && ev.notes.length) o.push("<h3>Notes recorded by the experiment</h3>" + list(ev.notes));
    if ((r.limitations || []).length) o.push("<h3>Limitations of this run</h3>" + list(r.limitations));
    var log = r.log || [];
    if (log.length) o.push('<details class="log"><summary>Run log (' + log.length + " lines, secrets redacted)</summary><pre>" + esc(log.slice(-300).map(function (l) { return (typeof l === "string" ? "" : (l.level ? "[" + l.level + "] " : "")) + u.redact(typeof l === "string" ? l : l.message); }).join("\n")) + "</pre></details>");
    return o.join("");
  }

  function create(root, opts) {
    opts = opts || {};
    var scn = opts.scenarioId;
    root.classList.add("rv", "ev");
    root.innerHTML = '<div class="ev-prov"></div><div class="ev-verdict-host"></div>' +
      '<section class="rv-sec" aria-labelledby="ev-h-arch"><h2 id="ev-h-arch">Components involved <span class="ea-tag">DIAGRAM, static</span></h2><div class="ev-arch"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-rel"><h2 id="ev-h-rel">Reliability panel <span class="muted small" id="ev-kpi-src"></span></h2><div class="kpi-grid ev-kpis"></div>' +
      '<h3>Expected versus observed</h3><div class="ev-exp"></div><div class="rv-inv"><h3>Invariants</h3><div class="ev-inv"></div></div><h3>Latency</h3><div class="ev-lat"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-tr"><h2 id="ev-h-tr">Event trace timeline</h2><div class="ev-trace"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-f"><h2 id="ev-h-f">Fault injection and component state</h2><div class="ev-live" hidden></div><div class="ev-faults"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-c"><h2 id="ev-h-c">Comparison</h2><div class="ev-cmp"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-e"><h2 id="ev-h-e">Evidence and export</h2><div class="ev-actions"></div><div class="ev-evidence"></div></section>' +
      '<section class="rv-sec" aria-labelledby="ev-h-x"><h2 id="ev-h-x">Technical explanation</h2><div class="ev-explain"></div></section>';
    var q = function (s) { return root.querySelector(s); };
    var lastSig = null, liveFn = null;

    function liveStates(m) {
      var host = q(".ev-live");
      if (!m.running) { host.hidden = true; if (liveFn) { PL.evlive.unsubscribe(liveFn); liveFn = null; } return; }
      host.hidden = false;
      function draw() {
        if (!root.isConnected) { if (liveFn) PL.evlive.unsubscribe(liveFn); liveFn = null; return; }
        var ls = PL.evlive.state, keys = Object.keys(ls.byKey);
        host.innerHTML = '<div class="ea-livebox ' + (ls.status === "ok" ? "ok" : "na") + '"><b>LIVE OBSERVED STATES</b> ' + (ls.status === "ok" ? '<span class="small">GET /api/events/live, read ' + esc(u.fmtShortTime(ls.at)) + "</span>" : "<span>live state unavailable</span> <span class=\"small\">(" + esc(ls.error || "waiting") + ")</span>") + "</div>" +
          (keys.length ? '<div class="table-scroll"><table class="data"><thead><tr><th scope="col">Component</th><th scope="col">Observed state</th><th scope="col">Observed by</th></tr></thead><tbody>' + keys.map(function (k) { var e = ls.byKey[k]; return "<tr><th scope=\"row\">" + esc(k) + "</th><td>" + (e.state ? '<span class="ef-dot" style="background:' + (PL.evc.STATE_COLORS[e.state] || "#9aa7b4") + '"></span>' + esc(e.state) + (e.detail ? ' <span class="small muted">' + esc(e.detail) + "</span>" : "") : e.text ? esc(e.text) : "<span class=\"na\">live state unavailable</span>") + "</td><td>" + (e.observedBy ? esc(e.observedBy) : nm()) + "</td></tr>"; }).join("") + "</tbody></table></div>" : "");
      }
      if (!liveFn) { liveFn = draw; PL.evlive.start(liveFn); } else draw();
    }

    function renderAll(m) {
      var r = m.result, ev = evOf(r), meta = m.meta || {}, liveK = m.kpis || {};
      q(".ev-prov").innerHTML = provenance(m, r) + (meta.implemented === false ? '<div class="notice warn" role="note"><b>NOT RUN: this experiment is not implemented yet.</b> ' + esc(meta.notRunReason || meta.reason || "The orchestrator marks it as a placeholder.") + " Running it ends NOT RUN; no result is invented.</div>" : "");
      q(".ev-verdict-host").innerHTML = verdict(m, r);
      var hl = ev && ev.architectureHighlight;
      q(".ev-arch").innerHTML = hl && hl.length && PL.ea ? '<p class="muted small">Highlighted: the components this experiment declares (<code>events.architectureHighlight</code>: ' + esc(hl.join(", ")) + '). <a href="#/events/architecture/' + encodeURIComponent((ev && ev.experiment) || scn) + '">Open in the Architecture Explorer</a></p><div class="diagram-wrap">' + PL.ea.svg({ hlKeys: hl, interactive: false, live: false }) + "</div>" : '<p class="muted">' + (r ? "This result declares no architectureHighlight." : "The highlighted components appear once a result is loaded.") + ' <a href="#/events/architecture/' + encodeURIComponent(scn) + '">Open the Architecture Explorer</a></p>';
      q("#ev-kpi-src").textContent = ev ? "(events.kpis: counts are kept separate, nothing is derived)" : "(no measurement yet)";
      q(".ev-kpis").innerHTML = kpiCards(ev && ev.kpis, m.running, liveK);
      q(".ev-exp").innerHTML = expectedTable(ev);
      q(".ev-inv").innerHTML = invariantTable(r, meta, m.running);
      q(".ev-lat").innerHTML = latencyTable(ev);
      q(".ev-trace").innerHTML = ev ? PL.et.html(ev.trace) : '<p class="chart-empty">No trace: the run has not produced one.</p>';
      liveStates(m);
      PL.ef.mount(q(".ev-faults"), ev || {}, r || {});
      if (!r && meta.faults && meta.faults.length) q(".ev-faults").insertAdjacentHTML("afterbegin", "<h3>Declared faults (experiment descriptor)</h3>" + list(meta.faults.map(function (f) { return typeof f === "string" ? f : u.fmtAny(f); })));
      PL.ec.variants(q(".ev-cmp"), ev && ev.comparison);
      var act = q(".ev-actions"); u.clear(act);
      if (r) {
        var apiRun = !r.fixture && m.live !== false && r.runId;
        act.appendChild(u.h("button", { class: "btn btn-secondary", type: "button", onclick: function () { u.download("perf-lab-" + r.runId + ".json", JSON.stringify(r, null, 2), "application/json"); } }, "Export result.json"));
        act.appendChild(u.h("button", { class: "btn btn-secondary", type: "button", onclick: function () { u.download("perf-lab-" + r.runId + "-events.csv", csv(r), "text/csv"); } }, "Export events CSV"));
        if (apiRun && PL.api) act.appendChild(u.h("a", { class: "btn btn-secondary", href: PL.api.exportUrl(r.runId, "html"), target: "_blank", rel: "noopener" }, "Open report.html"));
        else act.appendChild(u.h("span", { class: "muted small" }, r.fixture ? "A fixture has no report.html." : "report.html of a recorded run is stored beside its result.json in perf-lab/recorded/" + (r.runId || "<run>") + "/."));
        var g = PL.app && PL.app.grafanaFor ? PL.app.grafanaFor(r, scn) : null;
        act.appendChild(u.h("a", { class: "btn btn-secondary" + (g ? "" : " disabled"), href: g || null, "aria-disabled": g ? null : "true", target: "_blank", rel: "noopener", title: g ? "Dashboard for this experiment with the run's time window" : "Grafana URL not available" }, "Open in Grafana"));
        act.appendChild(u.h("p", { class: "muted small ev-csvnote" }, "CSV columns: runId, experiment, variant, section (kpi, latency, trace), name, stat, value, unit, at, source, note. An unmeasured value is an empty cell with the note \"" + NM + "\"."));
      } else act.appendChild(u.h("p", { class: "muted" }, "Exports are available once a run has finished."));
      q(".ev-evidence").innerHTML = evidence(m, r, ev);
      var ex = [];
      ex.push('<div class="ex-grid"><div><h3>What this experiment tests</h3><p>' + esc(meta.summary || (r && r.summary) || "") + "</p>" + (meta.architecture ? "<h3>Architecture notes</h3><p>" + esc(meta.architecture) + "</p>" : "") + "<h3>Technical concepts</h3>" + list(meta.concepts || []) + "</div><div><h3>How to read the numbers</h3><ul><li>Counts are kept apart on purpose: accepted, admitted, confirmed, committed outbox rows, physical records, unique events, inbox rows and effects are different quantities.</li><li>Delivery is at-least-once; the business effect must be effectively once.</li><li>A trace stage that was not observed is shown as \"" + NM + "\", never estimated.</li></ul></div></div>");
      ex.push('<div class="ex-grid"><div><h3>Source files</h3><ul class="files">' + (meta.sourceFiles || []).map(function (f) { return "<li><code>" + esc(f) + "</code></li>"; }).join("") + '</ul></div><div><h3>Related tests</h3><ul class="files">' + (meta.tests || []).map(function (f) { return "<li><code>" + esc(f) + "</code></li>"; }).join("") + "</ul></div></div>");
      var lim = (meta.limitations || []).concat((r && r.limitations) || []); lim = lim.filter(function (x, i) { return lim.indexOf(x) === i; });
      ex.push("<h3>Limitations</h3>" + (lim.length ? list(lim) : '<p class="muted">None supplied.</p>'));
      q(".ev-explain").innerHTML = ex.join("");
    }
    return {
      update: function (m) { renderAll(m); },
      updateLive: function (m) { var s = JSON.stringify(m.kpis || {}); if (s === lastSig) return; lastSig = s; q(".ev-kpis").innerHTML = kpiCards(null, m.running, m.kpis || {}); },
      updateInvariants: function () { /* rendered with update() */ }
    };
  }

  PL.ev = { create: create, csv: csv, evOf: evOf };
})();
