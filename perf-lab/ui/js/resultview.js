/* Shared result renderer: KPI cards, Business Invariant table, charts, verification evidence and the
 * technical explanation. The live view, the replay view and the offline report.html all use it, so a
 * recorded run is rendered by exactly the same code as a live one.
 *
 *   var view = PL.rv.create(rootEl, { scenarioId: "S02", meta: scenarioMeta|null });
 *   view.update(model);   // model = { state, kpis, samples, result, log, live, running, meta }
 *
 * Rules: null/undefined is shown as N/A (never 0); series come from real samples only. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc, C = PL.charts.colors, NA = u.NA;

  var KPIS = [
    ["totalRequests", "Total requests", "int", "HTTP requests sent by the lab for this run."],
    ["distinctParticipants", "Distinct participants", "int", "Synthetic accounts that sent at least one request."],
    ["capacity", "Capacity", "int", "Seats of the primary event (PostgreSQL group_events.capacity)."],
    ["acceptedAdmissions", "Accepted admissions", "int", "Requests admitted by the Redis Lua script (202 or idempotent 200)."],
    ["confirmed", "Confirmed", "int", "Registrations in status CONFIRMED in PostgreSQL."],
    ["rejected", "Rejected (business)", "int", "Expected business rejections: 409 FULL, CLOSED, NOT_OPEN or CANCELLED."],
    ["duplicateRequests", "Duplicate requests", "int", "Repeated joins of the same participant (requests, not records)."],
    ["duplicateActiveRecords", "Duplicate active records", "int", "More than one active PostgreSQL row for one (event, participant). Must be 0.", "zero-good"],
    ["oversold", "Oversold seats", "int", "max(0, confirmed - capacity). Must be 0.", "zero-good"],
    ["remainingInventory", "Remaining inventory", "int", "Seats left in the Redis counter after the run."],
    ["pending", "Pending / in flight", "int", "Registrations not yet in a terminal state at the last read."],
    ["compensations", "Compensations", "int", "Seats released after a permanent fulfilment failure."],
    ["throughputRps", "Throughput", "num1", "Requests per second, average over the measured window.", null, "req/s"],
    ["p95AdmissionMs", "Admission P95", "ms", "95th percentile of the admission call latency (HTTP join request)."],
    ["p99AdmissionMs", "Admission P99", "ms", "99th percentile of the admission call latency."],
    ["p95FulfillmentMs", "Fulfilment P95", "ms", "95th percentile from admission until a terminal state is visible."]
  ];

  function fmtKpi(kind, v) {
    if (v == null || (typeof v === "number" && !isFinite(v))) return NA;
    if (kind === "int") return u.fmtInt(v);
    if (kind === "ms") return u.fmtMs(v);
    if (kind === "num1") return u.fmtNum(v, 1);
    return u.fmtAny(v);
  }

  /* ---------- derived series (from real consecutive samples only) ---------- */
  function seriesOf(samples, getter) {
    return samples.map(function (s) {
      var v = getter(s);
      return [s.t / 1000, u.isNum(v) ? v : null];
    });
  }
  function rateOf(samples, getter) {
    var pts = [];
    for (var i = 1; i < samples.length; i++) {
      var a = getter(samples[i - 1]), b = getter(samples[i]), dt = (samples[i].t - samples[i - 1].t) / 1000;
      pts.push([samples[i].t / 1000, u.isNum(a) && u.isNum(b) && dt > 0 ? Math.max(0, (b - a) / dt) : null]);
    }
    return pts;
  }
  function statusClass(code) {
    var c = String(code).charAt(0);
    return c === "2" ? "2xx" : c === "3" ? "3xx" : c === "4" ? "4xx" : c === "5" ? "5xx" : "other";
  }
  var CLASS_COLOR = { "2xx": C.green, "3xx": C.blue, "4xx": C.orange, "5xx": C.red, other: C.gray };
  var CLASS_NAME = { "2xx": "2xx accepted", "3xx": "3xx", "4xx": "4xx business rejection", "5xx": "5xx infrastructure error", other: "No response (timeout / connection)" };
  var STATUS_NAME = { "200": "200 OK (idempotent)", "202": "202 Accepted (QUEUED)", "204": "204 No Content", "400": "400 Bad Request", "401": "401 Unauthorized", "403": "403 Forbidden", "404": "404 Not Found", "409": "409 Conflict (business)", "429": "429 Too Many Requests", "500": "500 Server Error", "502": "502 Bad Gateway", "503": "503 Unavailable" };

  function classTotals(byStatus) {
    var t = {};
    Object.keys(byStatus || {}).forEach(function (k) { var c = statusClass(k); t[c] = (t[c] || 0) + (byStatus[k] || 0); });
    return t;
  }
  function latestSample(model) { var s = model.samples; return s && s.length ? s[s.length - 1] : null; }
  function lastWith(samples, getter) { for (var i = samples.length - 1; i >= 0; i--) { if (u.isNum(getter(samples[i]))) return samples[i]; } return null; }
  function g(path) { return function (s) { return u.getPath(s, path); }; }

  /* ---------- chart cards ---------- */
  function chartCards(scn) {
    var relevantRecovery = scn === "S05" || scn === "S06";
    var relevantComp = scn === "S06" || scn === "S08" || scn === "S05";
    return [
      { id: "rps", title: "Requests per second", desc: "Derived from the cumulative HTTP counters of consecutive real samples (change divided by elapsed time).",
        spec: function (m) {
          return { type: "line", yLabel: "requests / s", unit: "req/s", aria: "Requests per second over time", series: [
            { name: "Responses / s", color: C.blue, area: true, points: rateOf(m.samples, g(["http", "total"])) },
            { name: "Infrastructure errors / s", color: C.red, dash: "7 4", points: rateOf(m.samples, g(["http", "errors"])) }] };
        } },
      { id: "latwin", title: "Admission latency percentiles (sample window)", desc: "P50 / P95 / P99 of the admission call as measured per sample window by the lab client.",
        spec: function (m) {
          return { type: "line", yLabel: "latency (ms)", unit: "ms", aria: "Admission latency percentiles over time", series: [
            { name: "P50", color: C.green, points: seriesOf(m.samples, g(["latencyWindow", "admissionP50Ms"])) },
            { name: "P95", color: C.orange, points: seriesOf(m.samples, g(["latencyWindow", "admissionP95Ms"])) },
            { name: "P99", color: C.red, dash: "7 4", points: seriesOf(m.samples, g(["latencyWindow", "admissionP99Ms"])) }] };
        } },
      { id: "latcmp", title: "Admission vs fulfilment latency", desc: "Admission: time of the join request. Fulfilment: time from admission until the registration is terminal. Final run totals.",
        spec: function (m) {
          var l = (m.result && m.result.latency) || {}, a = l.admissionMs, f = l.fulfillmentMs;
          return { type: "bar", categories: ["P50", "P95", "P99", "Max"], unit: "ms", xLabel: "milliseconds", aria: "Admission versus fulfilment latency",
            empty: "Not measured in this run", series: a || f ? [
              { name: "Admission", color: C.blue, values: [a && a.p50, a && a.p95, a && a.p99, a && a.max] },
              { name: "Fulfilment", color: C.pink, values: [f && f.p50, f && f.p95, f && f.p99, f && f.max] }] : [] };
        } },
      { id: "statusDist", title: "HTTP status distribution", desc: "Responses by status code. 409 are expected business rejections; 5xx and missing responses are infrastructure errors.",
        spec: function (m) {
          var by = (m.result && m.result.http && m.result.http.byStatus) || (latestSample(m) && latestSample(m).http && latestSample(m).http.byStatus);
          var keys = Object.keys(by || {}).sort();
          return { type: "bar", categories: keys.map(function (k) { return STATUS_NAME[k] || k; }), unit: "responses", xLabel: "responses", aria: "HTTP status distribution",
            colors: keys.map(function (k) { return CLASS_COLOR[statusClass(k)]; }),
            series: keys.length ? [{ name: "Responses", color: C.blue, values: keys.map(function (k) { return by[k]; }) }] : [] };
        } },
      { id: "statusTime", title: "Outcome classes over time", desc: "Responses per sample interval, stacked by class (change of the cumulative per-status counters between real samples).",
        spec: function (m) {
          var S = m.samples, xs = [], cls = {};
          for (var i = 1; i < S.length; i++) {
            var a = classTotals(u.getPath(S[i - 1], ["http", "byStatus"])), b = classTotals(u.getPath(S[i], ["http", "byStatus"]));
            if (!u.getPath(S[i], ["http", "byStatus"])) continue;
            xs.push(S[i].t / 1000);
            Object.keys(CLASS_COLOR).forEach(function (c) { (cls[c] = cls[c] || []).push(Math.max(0, (b[c] || 0) - (a[c] || 0))); });
          }
          return { type: "stacked", xs: xs, yLabel: "responses per interval", unit: "", aria: "Outcome classes over time",
            stacks: Object.keys(cls).map(function (c) { return { name: CLASS_NAME[c], color: CLASS_COLOR[c], values: cls[c] }; }) };
        } },
      { id: "regStates", title: "Registration state distribution", desc: "Final registrations by state from the Status API / PostgreSQL. While running: the latest PostgreSQL counts.",
        spec: function (m) {
          var st = m.result && m.result.registrations && m.result.registrations.states, keys, vals, note;
          if (st) { keys = Object.keys(st); vals = keys.map(function (k) { return st[k]; }); }
          else {
            var s = lastWith(m.samples, g(["pg", "confirmed"])); keys = []; vals = [];
            if (s) { [["confirmed", "CONFIRMED (PostgreSQL, live)"], ["failed", "FAILED (PostgreSQL, live)"], ["active", "ACTIVE (PostgreSQL, live)"]].forEach(function (p) {
              if (u.isNum(s.pg[p[0]])) { keys.push(p[1]); vals.push(s.pg[p[0]]); } }); }
          }
          return { type: "bar", categories: keys, unit: "registrations", xLabel: "registrations", aria: "Registration state distribution",
            colors: keys.map(function (k) { return /CONFIRMED/.test(k) ? C.green : /FAILED/.test(k) ? C.red : /QUEUED|PENDING/.test(k) ? C.yellow : /ACTIVE/.test(k) ? C.blue : C.gray; }),
            series: keys.length ? [{ name: "Registrations", color: C.blue, values: vals }] : [] };
        } },
      { id: "redisInv", title: "Redis inventory over time", desc: "Remaining seat counter (groupevent:{id}:seats) and admitted set size (SCARD). Read-only samples of the primary event.",
        spec: function (m) {
          var cap = m.kpis && m.kpis.capacity;
          if (!u.isNum(cap) && m.result && m.result.events && m.result.events[0]) cap = m.result.events[0].capacity;
          return { type: "line", yLabel: "seats / participants", unit: "", aria: "Redis inventory over time",
            hlines: u.isNum(cap) ? [{ y: cap, label: "capacity " + cap, color: C.gray }] : [],
            series: [
              { name: "Seats remaining (Redis counter)", color: C.green, step: true, area: true, points: seriesOf(m.samples, g(["redis", "seats"])) },
              { name: "Admitted (SCARD)", color: C.orange, step: true, dash: "7 4", points: seriesOf(m.samples, g(["redis", "admitted"])) }] };
        } },
      { id: "pgConf", title: "PostgreSQL registrations over time", desc: "Confirmed, failed and active registration rows of the primary event, read from PostgreSQL once per sample.",
        spec: function (m) {
          return { type: "line", yLabel: "registrations", unit: "", aria: "PostgreSQL registrations over time", series: [
            { name: "Confirmed", color: C.green, step: true, area: true, points: seriesOf(m.samples, g(["pg", "confirmed"])) },
            { name: "Active (all active statuses)", color: C.blue, step: true, dash: "7 4", points: seriesOf(m.samples, g(["pg", "active"])) },
            { name: "Failed", color: C.red, step: true, points: seriesOf(m.samples, g(["pg", "failed"])) }] };
        } },
      { id: "stream", title: "Stream pending, lag and dead letters", desc: "XPENDING count, unread lag (XINFO GROUPS lag), stream length and dead-letter stream length.",
        spec: function (m) {
          var tl = m.result && m.result.recovery && m.result.recovery.timeline;
          return { type: "line", yLabel: "stream entries", unit: "", aria: "Stream pending and lag over time",
            markers: (tl || []).filter(function (e) { return u.isNum(e.t); }).map(function (e) { return { x: e.t / 1000, label: String(e.event).slice(0, 30) }; }),
            series: [
              { name: "Pending entries (PEL)", color: C.orange, step: true, area: true, points: seriesOf(m.samples, g(["redis", "streamPending"])) },
              { name: "Unread lag", color: C.cyan, step: true, points: seriesOf(m.samples, g(["redis", "streamLag"])) },
              { name: "Stream length", color: C.gray, step: true, dash: "3 5", points: seriesOf(m.samples, g(["redis", "streamLen"])) },
              { name: "Dead-letter length", color: C.red, step: true, dash: "7 4", points: seriesOf(m.samples, g(["redis", "dlqLen"])) }] };
        } },
      { id: "recovery", title: "Consumer recovery timeline", desc: "Real timestamped events recorded by the orchestrator during the fault and recovery.", show: function (m) { return relevantRecovery || !!(m.result && m.result.recovery); },
        spec: function (m) { var r = m.result && m.result.recovery; return { type: "timeline", events: (r && r.timeline) || [], aria: "Consumer recovery timeline" }; },
        after: function (m) {
          var r = m.result && m.result.recovery; if (!r) return "";
          var rows = [["Fault case", r.type], ["Accepted before recovery", r.acceptedBefore], ["Unread lag", r.unreadLag], ["Pending entries", r.pendingEntries], ["Reclaimed (XCLAIM)", r.reclaimed], ["Recovery duration", u.isNum(r.recoveryMs) ? u.fmtDuration(r.recoveryMs) : r.recoveryMs]];
          return kvTable(rows, "recovery-kv");
        } },
      { id: "compensation", title: "Inventory before and after", desc: "Event inventory at the start and at the end of the run (Redis counter, PostgreSQL seats_taken, confirmed registrations).", show: function (m) { return relevantComp; },
        spec: function (m) {
          var ev = (m.result && m.result.events) || [], e = ev[0];
          var cats = ["Redis seats remaining", "PostgreSQL seats_taken", "Confirmed registrations", "Capacity"];
          function vals(o) { return o ? [o.seatsRedis, o.seatsTaken, o.confirmed, e.capacity] : [null, null, null, null]; }
          return { type: "bar", categories: cats, unit: "seats", xLabel: "seats", aria: "Event inventory before and after",
            series: e ? [{ name: "Initial", color: C.gray, values: vals(e.initial) }, { name: "Final", color: C.green, values: vals(e.final) }] : [] };
        },
        after: function (m) { var k = m.kpis || {}; return kvTable([["Compensations (seats released after a permanent failure)", k.compensations]], "recovery-kv"); } },
      { id: "failedReasons", title: "Failure reasons", desc: "Persisted failure_reason of FAILED registrations.", show: function (m) { var f = m.result && m.result.registrations && m.result.registrations.failedReasons; return relevantComp || (f && Object.keys(f).length); },
        spec: function (m) {
          var f = (m.result && m.result.registrations && m.result.registrations.failedReasons) || {}, k = Object.keys(f);
          return { type: "bar", categories: k, unit: "registrations", xLabel: "registrations", aria: "Failure reasons", empty: "None recorded in this run",
            series: k.length ? [{ name: "FAILED", color: C.red, values: k.map(function (x) { return f[x]; }) }] : [] };
        } }
    ];
  }

  /* ---------- small html helpers ---------- */
  function kvTable(rows, cls) {
    return '<table class="kv ' + (cls || "") + '"><tbody>' + rows.filter(function (r) { return r; }).map(function (r) {
      return "<tr><th scope=\"row\">" + esc(r[0]) + "</th><td>" + esc(u.fmtAny(r[1])) + "</td></tr>";
    }).join("") + "</tbody></table>";
  }
  function objRows(o, skip) {
    return Object.keys(o || {}).filter(function (k) { return !skip || skip.indexOf(k) < 0; }).map(function (k) {
      var v = o[k];
      return [k, v && typeof v === "object" ? JSON.stringify(v) : v];
    });
  }
  function list(items) { return "<ul>" + (items || []).map(function (i) { return "<li>" + esc(typeof i === "string" ? i : i.name || JSON.stringify(i)) + "</li>"; }).join("") + "</ul>"; }
  function codeList(items) { return '<ul class="files">' + (items || []).map(function (i) { return '<li><code>' + esc(typeof i === "string" ? i : i.path || JSON.stringify(i)) + "</code></li>"; }).join("") + "</ul>"; }

  /* ---------- the view ---------- */
  function create(root, opts) {
    opts = opts || {};
    var scn = opts.scenarioId;
    if (/^C\d\d$/.test(String(scn)) && PL.cv) return PL.cv.create(root, opts);
    if (/^E\d\d$/.test(String(scn)) && PL.ev) return PL.ev.create(root, opts);
    var cards = chartCards(scn);
    root.classList.add("rv");
    root.innerHTML =
      '<section class="rv-sec" aria-labelledby="h-kpi"><h2 id="h-kpi">Key metrics</h2><div class="kpi-grid"></div></section>' +
      '<section class="rv-sec rv-inv" aria-labelledby="h-inv"><h2 id="h-inv">Business invariants</h2><div class="inv-wrap"></div></section>' +
      '<section class="rv-sec" aria-labelledby="h-ch"><h2 id="h-ch">Charts</h2><p class="muted">Every series is plotted from real samples taken during this run. A chart without data is marked as not measured; nothing is interpolated or reconstructed from totals.</p><div class="chart-grid"></div></section>' +
      '<section class="rv-sec" aria-labelledby="h-ev"><h2 id="h-ev">Verification evidence</h2><div class="evidence"></div></section>' +
      '<section class="rv-sec" aria-labelledby="h-ex"><h2 id="h-ex">Technical explanation</h2><div class="explain"></div></section>';
    var kpiGrid = root.querySelector(".kpi-grid"), invWrap = root.querySelector(".inv-wrap"),
      chartGrid = root.querySelector(".chart-grid"), evidence = root.querySelector(".evidence"), explain = root.querySelector(".explain");
    var cardEls = {};
    cards.forEach(function (c) {
      var el = document.createElement("article"); el.className = "chart-card"; el.setAttribute("aria-labelledby", "cc-" + c.id);
      el.innerHTML = '<h3 id="cc-' + c.id + '">' + esc(c.title) + '</h3><p class="chart-desc">' + esc(c.desc) + '</p><div class="chart-host"></div><div class="chart-extra"></div>';
      chartGrid.appendChild(el); cardEls[c.id] = el;
    });
    var explainBuilt = null;

    function renderKpis(m) {
      var k = m.kpis || {};
      kpiGrid.innerHTML = KPIS.map(function (d) {
        var v = k[d[0]], bad = false, good = false;
        if (d[4] === "zero-good" && u.isNum(v)) { bad = v > 0; good = v === 0; }
        var disp = fmtKpi(d[2], v), unit = d[5] && u.isNum(v) ? '<span class="kpi-unit"> ' + esc(d[5]) + "</span>" : "";
        var mark = bad ? '<span class="kpi-flag" aria-label="violated">✗</span>' : good ? '<span class="kpi-flag ok" aria-label="as expected">✓</span>' : "";
        return '<div class="kpi' + (v == null ? " kpi-na" : "") + (bad ? " kpi-bad" : "") + (good ? " kpi-good" : "") + '" title="' + esc(d[3]) + '"><div class="kpi-label">' + esc(d[1]) + '</div><div class="kpi-value">' + esc(disp) + unit + mark + "</div></div>";
      }).join("");
    }

    function invariantRows(m) {
      var res = m.result && m.result.invariants;
      if (res && res.length) return { rows: res, kind: "result" };
      var meta = (m.meta && m.meta.invariants) || [];
      return { rows: meta.map(function (i) {
        return { id: i.id, name: i.name, expected: i.expected, observed: null, result: m.running ? "PENDING" : "NOT RUN", source: null, at: null };
      }), kind: m.running ? "pending" : "template" };
    }
    function renderInvariants(m) {
      var inv = invariantRows(m), rows = inv.rows;
      var head = "";
      var overall = m.result && m.result.status ? m.result.status : null;
      if (inv.kind === "result") {
        var cnt = { PASS: 0, FAIL: 0, INCONCLUSIVE: 0 };
        rows.forEach(function (r) { if (cnt[r.result] != null) cnt[r.result]++; });
        head = '<div class="inv-summary">' + (overall ? "Run result: " + u.badgeHtml(overall) + " " : "") +
          '<span class="inv-counts">' + rows.length + " invariants: " + cnt.PASS + " PASS, " + cnt.FAIL + " FAIL, " + cnt.INCONCLUSIVE + " INCONCLUSIVE</span></div>";
      } else if (inv.kind === "pending") head = '<p class="muted">Invariants are verified when the run reaches VERIFYING. Until then they are pending, not passed.</p>';
      else if (m.result) head = '<p class="notice warn">This run ended (' + esc(m.result.status || "") + ') without evaluating its invariants, so none of them is shown as passed. Expected invariants of this scenario are listed with their verdict marked NOT RUN.</p>';
      else head = '<p class="muted">Expected invariants for this scenario. They are evaluated against PostgreSQL, Redis and the Status API after the run.</p>';
      var gaps = (m.result && m.result.measurementGaps) || [], blocked = m.result && m.result.blocked;
      var gapHtml = "";
      if (blocked) gapHtml += '<div class="notice warn"><b>Run blocked:</b> ' + esc(u.fmtAny(blocked.reason || blocked)) + "</div>";
      if (gaps.length) gapHtml += '<div class="notice warn"><b>Measurements that could not be collected (why a run is INCONCLUSIVE rather than PASS):</b><ul>' + gaps.map(function (x) { return "<li>" + esc(u.redact(x)) + "</li>"; }).join("") + "</ul></div>";
      if (!rows.length) { invWrap.innerHTML = head + gapHtml + '<p class="chart-empty">' + (inv.kind === "result" || m.result ? "No invariants were evaluated in this run." : "No invariant definitions available.") + "</p>"; return; }
      invWrap.innerHTML = head + '<div class="table-scroll"><table class="inv-table"><thead><tr><th scope="col">Invariant</th><th scope="col">Expected</th><th scope="col">Observed</th><th scope="col">Result</th><th scope="col">Evidence source</th><th scope="col">Verified at</th></tr></thead><tbody>' +
        rows.map(function (r) {
          return "<tr class=\"inv-" + esc(String(r.result).toLowerCase().replace(/ /g, "")) + "\"><th scope=\"row\">" + esc(r.name || r.id) + "</th><td>" + esc(u.fmtAny(r.expected)) + "</td><td class=\"obs\">" +
            (r.observed == null ? '<span class="na">' + NA + "</span>" : esc(u.fmtAny(r.observed))) + "</td><td>" + u.badgeHtml(r.result) + "</td><td>" +
            (r.source ? esc(r.source) : '<span class="na">' + NA + "</span>") + "</td><td class=\"mono\">" + (r.at ? esc(u.fmtTime(r.at)) : '<span class="na">' + NA + "</span>") + "</td></tr>";
        }).join("") + "</tbody></table></div>" + gapHtml;
    }

    function renderCharts(m, force) {
      var hasSamples = m.samples && m.samples.length > 0;
      cards.forEach(function (c) {
        var el = cardEls[c.id], vis = c.show ? !!c.show(m) : true;
        el.hidden = !vis; if (!vis) return;
        var host = el.querySelector(".chart-host"), spec = c.spec(m);
        spec.force = force;
        if (!hasSamples && !m.result) spec.empty = m.running ? "Waiting for the first real sample" : "Not measured in this run";
        else if (!spec.empty) spec.empty = "Not measured in this run";
        PL.charts.mount(host, spec);
        var ex = el.querySelector(".chart-extra");
        if (c.after) ex.innerHTML = c.after(m); else ex.innerHTML = "";
      });
    }

    function renderEvidence(m) {
      var r = m.result;
      if (!r) {
        evidence.innerHTML = '<p class="muted">' + (m.running ? "Evidence is collected during VERIFYING (PostgreSQL queries, Redis inspection, Status API reads) and appears here when the run ends." : "No run loaded. Evidence (snapshots, queries, configuration, environment, git commit) appears after a run.") + "</p>" + logHtml(m);
        return;
      }
      var o = [];
      o.push('<div class="ev-grid">');
      o.push('<div class="ev-box"><h3>Run</h3>' + kvTable([["Run id", r.runId], ["Scenario", (r.scenario && (r.scenario.id + " " + (r.scenario.title || ""))) || NA], ["Status", r.status], ["Started", u.fmtTime(r.startedAt)], ["Ended", u.fmtTime(r.endedAt)], ["Duration", u.fmtDuration(r.durationMs)],
        ["Git commit", r.git && r.git.commit], ["Git branch", r.git && r.git.branch], ["Working tree dirty", r.git && r.git.dirty], ["App version", r.app && r.app.version]]) + "</div>");
      o.push('<div class="ev-box"><h3>Environment</h3>' + kvTable(objRows(r.environment)) + "</div>");
      o.push('<div class="ev-box"><h3>Configuration</h3>' + kvTable(objRows(r.config)) + "</div>");
      var h = r.http || {};
      o.push('<div class="ev-box"><h3>HTTP outcome detail</h3>' + kvTable([["Total", h.total], ["Infrastructure errors (5xx, timeouts)", h.infrastructureErrors],
        ["Business rejections", h.businessRejections ? JSON.stringify(h.businessRejections) : null], ["Throughput avg (req/s)", h.throughputRps && h.throughputRps.avg], ["Throughput peak (req/s)", h.throughputRps && h.throughputRps.peak],
        ["Unexpected client errors (4xx other than business)", h.unexpectedClientErrors], ["Infrastructure error kinds", h.infrastructureErrorKinds && Object.keys(h.infrastructureErrorKinds).length ? JSON.stringify(h.infrastructureErrorKinds) : null],
        ["Observed peak in flight", h.observedConcurrency && h.observedConcurrency.peakInFlight], ["Burst spread (ms)", h.observedConcurrency && h.observedConcurrency.burstSpreadMs]]) + "</div>");
      if (r.fulfilment) o.push('<div class="ev-box"><h3>Fulfilment tracking (Status API polling)</h3>' + kvTable(objRows(r.fulfilment)) + "</div>");
      o.push("</div>");
      if (r.events && r.events.length) {
        o.push("<h3>Events under test</h3><div class=\"table-scroll\"><table class=\"data\"><thead><tr><th>Label</th><th>Event id</th><th>Capacity</th><th>Initial (Redis seats / seats_taken / confirmed / status)</th><th>Final</th></tr></thead><tbody>" +
          r.events.map(function (e) {
            function st(x) { return x ? [x.seatsRedis, x.seatsTaken, x.confirmed, x.status].map(u.fmtAny).join(" / ") : NA; }
            return "<tr><td>" + esc(e.label) + '</td><td class="mono">' + esc(e.id) + "</td><td>" + esc(u.fmtAny(e.capacity)) + "</td><td>" + esc(st(e.initial)) + "</td><td>" + esc(st(e.final)) + "</td></tr>";
          }).join("") + "</tbody></table></div>");
      }
      var sn = r.snapshots;
      if (sn && (sn.pre || sn.post)) {
        o.push('<h3>Snapshots before and after</h3><div class="ev-grid">');
        [["Before the run", sn.pre], ["After verification", sn.post]].forEach(function (p) {
          o.push('<div class="ev-box"><h4>' + esc(p[0]) + "</h4>" + (p[1] ? "<h5>Redis</h5>" + kvTable(objRows(p[1].redis)) + "<h5>PostgreSQL</h5>" + kvTable(objRows(p[1].pg)) : '<p class="na">N/A</p>') + "</div>");
        });
        o.push("</div>");
      }
      if (r.latency) {
        o.push("<h3>Latency</h3><div class=\"table-scroll\"><table class=\"data\"><thead><tr><th>Stage</th><th>P50</th><th>P95</th><th>P99</th><th>Max</th></tr></thead><tbody>" +
          [["Admission", r.latency.admissionMs], ["Fulfilment", r.latency.fulfillmentMs]].map(function (p) {
            var x = p[1]; return "<tr><th scope=\"row\">" + p[0] + "</th>" + ["p50", "p95", "p99", "max"].map(function (k) { return "<td>" + esc(x ? u.fmtMs(x[k]) : NA) + "</td>"; }).join("") + "</tr>";
          }).join("") + "</tbody></table></div>");
      }
      if (r.observations && r.observations.length) o.push("<h3>Observations</h3>" + list(r.observations.map(function (x) { return typeof x === "string" ? x : JSON.stringify(x); })));
      var lim = (r.limitations || []);
      if (lim.length) o.push("<h3>Limitations of this run</h3>" + list(lim));
      o.push(logHtml(m));
      evidence.innerHTML = o.join("");
    }
    function logHtml(m) {
      var log = (m.result && m.result.log) || m.log || [];
      if (!log.length) return "";
      var lines = log.slice(-300).map(function (l) {
        var lvl = typeof l === "string" ? "" : l.level || "", msg = typeof l === "string" ? l : l.message;
        return (lvl ? "[" + lvl + "] " : "") + u.redact(msg);
      });
      return '<details class="log"><summary>Run log (' + log.length + " lines, secrets redacted)</summary><pre>" + esc(lines.join("\n")) + "</pre></details>";
    }

    function renderExplain(m) {
      var key = (m.meta ? "m" : "n") + scn + (m.result ? "r" + m.result.runId : "") + (m.running ? "x" : "");
      if (explainBuilt === key) return;
      explainBuilt = key;
      var c = PL.content.get(scn), meta = m.meta || {};
      if (!c && !meta.title) { explain.innerHTML = '<p class="muted">No description available for this scenario.</p>'; return; }
      c = c || {};
      var o = [];
      o.push("<div class=\"ex-grid\">");
      o.push('<div><h3>The problem</h3><p>' + esc(c.problem || meta.summary || "") + "</p><h3>Why this architecture solves it</h3><p>" + esc(c.why || "") + "</p></div>");
      o.push('<div><h3>Components involved</h3><ul>' + (c.components || []).map(function (p) { return "<li><b>" + esc(p[0]) + ":</b> " + esc(p[1]) + "</li>"; }).join("") + "</ul></div>");
      o.push("</div>");
      o.push('<h3>Architecture, components highlighted for this scenario</h3><p class="muted">' + esc(PL.content.diagramNote(scn)) + " Highlighted components are marked with a filled dot and a thick outline; the rest are dimmed.</p>");
      o.push('<div class="diagram-wrap">' + PL.content.diagram(scn) + "</div>");
      if (c.steps) o.push("<ol class=\"steps\">" + c.steps.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + "</ol>");
      o.push("<h3>Expected vs observed</h3>");
      var inv = invariantRows(m);
      if (inv.kind === "result") o.push("<ul class=\"eo\">" + inv.rows.map(function (r) { return "<li>" + u.badgeHtml(r.result) + " <b>" + esc(r.name || r.id) + "</b>: expected " + esc(u.fmtAny(r.expected)) + "; observed " + esc(r.observed == null ? NA : u.fmtAny(r.observed)) + "</li>"; }).join("") + "</ul>");
      else o.push('<p class="muted">Observed values appear here after a run. Expected: ' + esc(((meta.invariants || []).map(function (i) { return i.name; })).join("; ") || NA) + "</p>");
      var src = (meta.sourceFiles && meta.sourceFiles.length ? meta.sourceFiles : c.sources) || [], tests = (meta.tests && meta.tests.length ? meta.tests : c.tests) || [];
      o.push('<div class="ex-grid"><div><h3>Source files</h3>' + codeList(src) + "</div><div><h3>Related tests</h3>" + codeList(tests) + "</div></div>");
      var lim = (meta.limitations || []).concat((m.result && m.result.limitations) || []);
      lim = lim.filter(function (x, i) { return lim.indexOf(x) === i; });
      o.push("<h3>Limitations</h3>" + (lim.length ? list(lim) : "<p class=\"muted\">No scenario limitations were supplied.</p>"));
      explain.innerHTML = o.join("");
    }

    return {
      update: function (m, o) {
        var force = o && o.force;
        renderKpis(m); renderInvariants(m); renderCharts(m, force); renderEvidence(m); renderExplain(m);
      },
      updateLive: function (m) { renderKpis(m); renderCharts(m, false); },
      updateInvariants: function (m) { renderInvariants(m); }
    };
  }

  /* Merge the live KPI stream with the final result (result wins). */
  function mergeKpis(live, result) {
    var o = {}, k;
    for (k in (live || {})) o[k] = live[k];
    for (k in ((result && result.kpis) || {})) o[k] = result.kpis[k];
    return o;
  }


  /* ---------- recorded-run banner (replay and offline report) ---------- */
  function envSummary(r) {
    var e = r.environment || {}, bits = [];
    if (e.os) bits.push(e.os + (e.arch ? " " + e.arch : ""));
    if (e.cpu) bits.push(e.cpu);
    if (e.cpus) bits.push(e.cpus + " CPUs");
    if (e.memoryGiB) bits.push(e.memoryGiB + " GiB RAM");
    if (e.docker && (e.docker.cpus || e.docker.memoryGiB)) bits.push("Docker " + (e.docker.cpus || "?") + " CPUs / " + (e.docker.memoryGiB || "?") + " GiB");
    if (e.composeProject) bits.push("project " + e.composeProject);
    return bits.join(" \u00B7 ") || NA;
  }
  function configSummary(r) {
    var c = r.config || {};
    var k = Object.keys(c).filter(function (x) { return c[x] == null || typeof c[x] !== "object"; });
    return k.map(function (x) { return x + "=" + c[x]; }).join(", ") || NA;
  }
  function isFixtureResult(r) { return r.fixture === true || /DEV FIXTURE/i.test(JSON.stringify(r.environment || {})); }
  function recordedBanner(result) {
    var el = document.createElement("section");
    el.className = "banner-recorded"; el.setAttribute("role", "note"); el.setAttribute("aria-label", "Recorded test run notice");
    var git = result.git || {};
    el.innerHTML = '<div class="br-title"><span aria-hidden="true">\u23FA </span>RECORDED TEST RUN</div>' +
      '<div class="br-text">Not live. Nothing on this page was measured just now; it replays the stored result of an earlier run.</div>' +
      '<dl class="br-facts"><dt>Original run</dt><dd>' + esc(u.fmtTime(result.startedAt)) + " (" + esc(result.runId || NA) + ")</dd>" +
      "<dt>Git commit</dt><dd>" + esc(git.commit || NA) + esc(git.dirty ? " (working tree had uncommitted changes)" : "") + "</dd>" +
      "<dt>Environment</dt><dd>" + esc(envSummary(result)) + "</dd>" +
      "<dt>Configuration</dt><dd>" + esc(configSummary(result)) + "</dd></dl>" +
      (isFixtureResult(result) ? '<div class="br-fixture">This stored result is DEV FIXTURE sample data: not measured.</div>' : "");
    return el;
  }

  PL.rv = { create: create, mergeKpis: mergeKpis, KPIS: KPIS, recordedBanner: recordedBanner, envSummary: envSummary, configSummary: configSummary, isFixtureResult: isFixtureResult };
})();
