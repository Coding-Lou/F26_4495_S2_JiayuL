/* Result view of the "Cache Performance and Consistency" scenarios (C01-C12). Same contract as PL.rv.create:
 *   var view = PL.cv.create(rootEl, { scenarioId, meta });  view.update(model, {force}); view.updateLive(model);
 * Three kinds of content are kept visibly apart: the ILLUSTRATIVE architecture diagram (boxes and arrows),
 * LIVE counters of the run in progress, and RECORDED / MEASURED figures of a stored result. Every number is a
 * before/after difference taken around a measured phase; nothing is animated, interpolated or invented, and a
 * missing value is N/A, never 0. Improvement percentages are computed here from the recorded medians. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc, NA = u.NA;

  var KPIS = [
    ["totalReads", "Total read requests", "int", "Logical reads of the event detail counted by the replicas during the headline phase (counter delta)."],
    ["hitRatioPct", "Overall cache hit ratio", "pct", "Share of reads that did not cause a metadata load: (reads - origin loads) / reads. Coalesced followers count as not loading."],
    ["l0Hits", "L0 hits (request scope)", "int", "Reads answered from the request-scoped cache. A single HTTP read never reads twice, so this stays 0 outside focused tests."],
    ["l1Hits", "L1 hits (Caffeine)", "int", "Reads served by the in-JVM cache."],
    ["l2Hits", "L2 hits (Redis)", "int", "Reads served by the shared cache after an L1 miss."],
    ["originLoads", "PostgreSQL metadata loads", "int", "Statements really sent to PostgreSQL to load the event metadata (otc.cache.origin.loads{resource=event_detail})."],
    ["singleFlightLeaders", "Local single-flight leaders", "int", "Rebuilds led inside a JVM; followers share the leader's result."],
    ["distributedLeaders", "Distributed leaders", "int", "Rebuilds led under the Redis lock."],
    ["coalescedRequests", "Coalesced requests", "int", "Reads that waited for a leader instead of loading PostgreSQL."],
    ["lockAcquisitions", "Distributed lock acquisitions", "int", "Successful SET NX PX of the rebuild lock."],
    ["fenceRejections", "Fence rejections", "int", "Cache populations refused by the Redis Lua script (stale version, superseded, lock not owned)."],
    ["readP95Ms", "Read P95", "ms", "95th percentile of the lab client's time to the full response (nearest rank)."],
    ["readP99Ms", "Read P99", "ms", "99th percentile of the lab client's time to the full response (nearest rank)."]
  ];

  function f(kind, v) {
    if (v == null || (typeof v === "number" && !isFinite(v))) return NA;
    if (kind === "ms") return u.fmtMs(v);
    if (kind === "pct") return u.fmtNum(v, 2) + " %";
    if (kind === "num1") return u.fmtNum(v, 1);
    return u.fmtInt(v);
  }
  function num(v, d) { return typeof v === "number" && isFinite(v) ? (Number.isInteger(v) ? u.fmtInt(v) : u.fmtNum(v, d == null ? 1 : d)) : NA; }
  function pctChange(before, after, lowerIsBetter) {
    if (typeof before !== "number" || typeof after !== "number" || !isFinite(before) || !isFinite(after) || before <= 0) return null;
    var p = lowerIsBetter ? (before - after) / before * 100 : (after - before) / before * 100;
    return Math.round(p * 10) / 10;
  }
  function imprHtml(p, word) {
    if (p == null) return '<span class="na">N/A</span>';
    return '<span class="cv-impr' + (p < 0 ? " neg" : "") + '">' + (p >= 0 ? "" : "") + u.fmtNum(p, 1) + " % " + esc(word) + "</span>";
  }

  function layersOf(res) { return res && res.cache && res.cache.phases ? res.cache.phases : []; }
  function headline(res) {
    var ph = layersOf(res); if (!ph.length) return null;
    var h = res.cache.headline;
    return ph.filter(function (p) { return p.label === h; })[0] || ph[0];
  }
  function liveKpis(L) {
    if (!L) return null;
    var r = L.reads || {}, t = (r.l0 || 0) + (r.l1 || 0) + (r.l2 || 0) + (r.origin || 0) + (r.coalesced || 0);
    return {
      totalReads: t, hitRatioPct: t > 0 ? Math.round((t - (r.origin || 0)) / t * 10000) / 100 : null, l0Hits: L.layers.l0.hit, l1Hits: r.l1, l2Hits: r.l2, originLoads: L.origin.detail,
      singleFlightLeaders: L.singleFlight.localLeaders, distributedLeaders: L.singleFlight.distributedLeaders, coalescedRequests: r.coalesced,
      lockAcquisitions: L.lock.acquired, fenceRejections: L.fence.rejectedTotal, readP95Ms: null, readP99Ms: null
    };
  }

  /* ---------- the four-layer flow ---------- */
  function flowSvg(d, caption) {
    var W = 1100, H = 330;
    var o = ['<svg class="cv-flow" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Four-layer read path L0 request scope, L1 Caffeine, L2 Redis, L3 PostgreSQL with measured hits, misses and origin loads">'];
    o.push('<defs><marker id="cv-arrow" markerWidth="10" markerHeight="8" refX="9" refY="4" orient="auto"><path d="M0,0 L10,4 L0,8 z" fill="#a9b7c6"/></marker></defs>');
    var bx = [20, 296, 572, 848], bw = 232, by = 40, bh = 170;
    var names = [["L0", "Request scope"], ["L1", "Caffeine (per JVM)"], ["L2", "Redis (shared)"], ["L3", "PostgreSQL"]];
    function tx(x, y, cls, t, anchor) { return '<text x="' + x + '" y="' + y + '" class="' + cls + '"' + (anchor ? ' text-anchor="' + anchor + '"' : "") + ">" + esc(t) + "</text>"; }
    for (var i = 0; i < 4; i++) {
      o.push('<rect class="box' + (i === 3 ? " origin" : "") + '" x="' + bx[i] + '" y="' + by + '" width="' + bw + '" height="' + bh + '" rx="10"/>');
      o.push(tx(bx[i] + 14, by + 28, "t-num", names[i][0] + " · " + names[i][1]));
      if (i < 3) o.push('<path class="arrow" d="M' + (bx[i] + bw + 4) + "," + (by + bh / 2) + " L" + (bx[i + 1] - 6) + "," + (by + bh / 2) + '"/>'), o.push('<text x="' + ((bx[i] + bw + bx[i + 1]) / 2) + '" y="' + (by + bh / 2 - 9) + '" class="t-mute" style="font-size:12px" text-anchor="middle">miss</text>');
    }
    function pair(i, hit, miss, extra) {
      o.push(tx(bx[i] + 14, by + 70, "t-mute", "hits"));
      o.push('<text x="' + (bx[i] + bw - 14) + '" y="' + (by + 70) + '" class="t-num hit" text-anchor="end">' + esc(num(hit)) + "</text>");
      o.push(tx(bx[i] + 14, by + 100, "t-mute", "misses"));
      o.push('<text x="' + (bx[i] + bw - 14) + '" y="' + (by + 100) + '" class="t-num miss" text-anchor="end">' + esc(num(miss)) + "</text>");
      if (extra) o.push(tx(bx[i] + 14, by + 130, "t-mute", extra));
    }
    if (d) {
      pair(0, d.layers.l0.hit, d.layers.l0.miss, "memoized per HTTP request");
      pair(1, d.layers.l1.hit, d.layers.l1.miss, "negative hits " + num(d.negativeHits));
      pair(2, d.layers.l2.hit, d.layers.l2.miss, "errors / fallbacks " + num(d.layers.l2.error));
      o.push(tx(bx[3] + 14, by + 70, "t-mute", "metadata loads"));
      o.push('<text x="' + (bx[3] + bw - 14) + '" y="' + (by + 70) + '" class="t-num" text-anchor="end">' + esc(num(d.origin.detail)) + "</text>");
      o.push(tx(bx[3] + 14, by + 100, "t-mute", "seat-count loads"));
      o.push('<text x="' + (bx[3] + bw - 14) + '" y="' + (by + 100) + '" class="t-num" text-anchor="end">' + esc(num(d.origin.seats)) + "</text>");
      o.push(tx(bx[3] + 14, by + 130, "t-mute", "revision loads " + num(d.origin.revision)));
    } else {
      for (var j = 0; j < 4; j++) o.push(tx(bx[j] + 14, by + 90, "t-mute", "no measurement"));
    }
    // served-by bar
    var r = d && d.reads, tot = r ? (r.l0 + r.l1 + r.l2 + r.origin + r.coalesced) : 0;
    o.push(tx(20, 250, "t-mute", d ? "Reads by the layer that finally served them (" + num(tot) + " reads)" : "Reads by serving layer: not measured"));
    if (r && tot > 0) {
      var cols = [["l0", "L0", "#9d7cd8"], ["l1", "L1", "#56d364"], ["l2", "L2", "#6cb6ff"], ["coalesced", "coalesced", "#e3c94a"], ["origin", "PostgreSQL", "#ff9f1a"]], x = 20, wTot = 1060;
      cols.forEach(function (c) {
        var w = r[c[0]] / tot * wTot; if (w <= 0) return;
        o.push('<rect x="' + x.toFixed(1) + '" y="262" width="' + w.toFixed(1) + '" height="22" fill="' + c[2] + '"/>');
        if (w > 70) o.push('<text x="' + (x + 6).toFixed(1) + '" y="278" style="fill:#0b0f14;font-size:13px;font-weight:700">' + esc(c[1] + " " + num(r[c[0]])) + "</text>");
        x += w;
      });
      o.push(tx(20, 308, "t-mute", "L0 " + num(r.l0) + " · L1 " + num(r.l1) + " · L2 " + num(r.l2) + " · coalesced " + num(r.coalesced) + " · PostgreSQL " + num(r.origin)));
    }
    o.push(tx(W - 20, 24, "t-mute", caption || "", "end"));
    o.push("</svg>");
    return o.join("");
  }

  /* ---------- tables ---------- */
  function tbl(head, rows, cls) {
    return '<div class="table-scroll"><table class="data ' + (cls || "") + '"><thead><tr>' + head.map(function (c) { return '<th scope="col"' + (c.num ? ' class="num"' : "") + ">" + esc(c.t || c) + "</th>"; }).join("") + "</tr></thead><tbody>" +
      rows.map(function (r) { return "<tr>" + r.map(function (c, i) { var isHtml = c && c.html != null; var n = head[i] && head[i].num; return "<td" + (n ? ' class="num"' : "") + ">" + (isHtml ? c.html : esc(c == null ? NA : (typeof c === "number" ? num(c) : c))) + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
  }
  function kv(rows) {
    return '<table class="kv"><tbody>' + rows.filter(Boolean).map(function (r) { return '<tr><th scope="row">' + esc(r[0]) + "</th><td>" + esc(u.fmtAny(r[1])) + "</td></tr>"; }).join("") + "</tbody></table>";
  }
  function list(items) { return "<ul>" + (items || []).map(function (i) { return "<li>" + esc(i) + "</li>"; }).join("") + "</ul>"; }
  function codeList(items) { return '<ul class="files">' + (items || []).map(function (i) { return "<li><code>" + esc(i) + "</code></li>"; }).join("") + "</ul>"; }

  function comparisonHtml(scn, c) {
    var rows = c.comparison; if (!rows || !rows.length) return "";
    if (scn === "C09") {
      var tr = rows.map(function (r) {
        var lower = r.key !== "rps", p = pctChange(r.uncached && r.uncached.median, r.multilayer && r.multilayer.median, lower);
        function cellOf(x) { return x ? esc(num(x.median)) + ' <span class="muted small">(' + esc(num(x.min)) + " .. " + esc(num(x.max)) + ")</span>" : NA; }
        return [r.metric, { html: cellOf(r.uncached) }, { html: cellOf(r.multilayer) }, { html: imprHtml(p, lower ? "reduction" : "increase") }];
      });
      return "<p class=\"muted\">Median of the measured trials with min .. max in brackets. The percentage is computed here from those recorded medians (nothing is hard-coded).</p>" +
        tbl([{ t: "Metric" }, { t: "Uncached", num: true }, { t: "Multi-layer", num: true }, { t: "Multi-layer vs uncached", num: true }], tr, "cv-cmp");
    }
    if (scn === "C04") {
      var A = rows.filter(function (x) { return x.variant === "uncached"; })[0], B = rows.filter(function (x) { return x.variant === "uncoalesced"; })[0];
      var tr4 = rows.map(function (r) {
        return [r.label, r.readers, r.originDetail, r.originSeats, r.dbScans, r.leaders, r.coalesced, r.lockAcquired, r.p50, r.p95, r.p99, r.throughputRps, r.errors,
          { html: A && r !== A ? imprHtml(pctChange(A.originDetail, r.originDetail, true), "fewer loads") : '<span class="na">baseline</span>' },
          { html: B && r !== B && r.variant !== "uncached" ? imprHtml(pctChange(B.originDetail, r.originDetail, true), "fewer loads") : '<span class="na">N/A</span>' }];
      });
      var nums = ["Readers", "Metadata loads", "Seat loads", "DB table scans", "Leaders", "Coalesced", "Lock acq.", "P50 ms", "P95 ms", "P99 ms", "req/s", "Errors"].map(function (t) { return { t: t, num: true }; });
      return '<p class="muted">One cold event per configuration, all readers released in one burst. Metadata loads are counted by the application; "DB table scans" by PostgreSQL itself (it includes about 0.6 scans/s of background and the seat-count loads). Percentages are computed here from the recorded counts.</p>' +
        tbl([{ t: "Configuration" }].concat(nums, [{ t: "vs uncached", num: true }, { t: "vs no coalescing", num: true }]), tr4, "cv-cmp");
    }
    var keys = Object.keys(rows[0]).filter(function (k) { return k !== "note"; });
    return tbl(keys.map(function (k) { return { t: k, num: typeof rows[0][k] === "number" }; }), rows.map(function (r) { return keys.map(function (k) { var v = r[k]; return v && typeof v === "object" ? JSON.stringify(v) : v; }); }), "cv-cmp");
  }

  function replicasHtml(res) {
    var ph = headline(res); if (!ph || !ph.perReplica) return "";
    var names = Object.keys(ph.perReplica); if (names.length < 2) return "";
    return "<h3>Per replica (counter deltas of the headline phase)</h3>" + tbl([{ t: "Replica" }, { t: "Reads", num: true }, { t: "L1 hits", num: true }, { t: "L2 hits", num: true }, { t: "Metadata loads", num: true }, { t: "Local leaders", num: true }, { t: "Lock acq.", num: true }, { t: "Lock contention", num: true }, { t: "Fence rejected", num: true }, { t: "Invalidation: relay / pub-sub / sweep", num: true }],
      names.map(function (n) { var a = ph.perReplica[n]; return [n, a.reads.total, a.reads.l1, a.reads.l2, a.origin.detail, a.singleFlight.localLeaders, a.lock.acquired, a.lock.contention, a.fence.rejectedTotal, a.invalidation.processedRelay + " / " + a.invalidation.processedPubsub + " / " + a.invalidation.processedReconcile]; }));
  }

  function timelineHtml(scn, res) {
    var tl = res.cache && res.cache.timeline; if (!tl || !tl.length) return "";
    var inv = {}; (res.invariants || []).forEach(function (i) { inv[i.id] = i; });
    var t0 = Date.parse(tl[0].at);
    var map = scn === "C06" ? [[/loaded revision/, "A_LOADED_V1"], [/committed/, "B_COMMITTED_V2"], [/fence advanced/, "FENCE_ADVANCED"], [/resumes|released/, "STALE_POPULATION_REJECTED"], [/next read/, "NEXT_READ_V2"]] : [];
    var verdict = "";
    if (scn === "C06") {
      var ids = ["A_LOADED_V1", "B_COMMITTED_V2", "FENCE_ADVANCED", "STALE_POPULATION_REJECTED", "OBSOLETE_NEVER_CACHED", "NEXT_READ_V2"];
      var rs = ids.map(function (k) { return inv[k] ? inv[k].result : null; });
      var v = rs.indexOf("FAIL") >= 0 ? "FAIL" : (rs.some(function (x) { return x == null || x !== "PASS"; }) ? "INCONCLUSIVE" : "PASS");
      verdict = '<p class="inv-summary">Independent verification of the race: ' + u.badgeHtml(v) + ' <span class="inv-counts">from the PostgreSQL revision, the replica state endpoint and the rejection counter, not from this timeline</span></p>';
    }
    var items = tl.map(function (e, i) {
      var k = null; map.forEach(function (m) { if (m[0].test(e.label)) k = m[1]; });
      var iv = k && inv[k], cls = iv ? (iv.result === "PASS" ? "ok" : iv.result === "FAIL" ? "bad" : "unk") : "";
      var rel = (Date.parse(e.at) - t0);
      return '<li class="' + cls + '"><span class="when">+' + esc(num(rel)) + " ms · " + esc(e.at.slice(11, 23)) + "</span> " + esc(e.label) + (iv ? " " + u.badgeHtml(iv.result) : "") +
        (iv ? "<details><summary>Verifier evidence</summary>" + esc(iv.observed) + " <span class=\"muted\">(" + esc(iv.source) + ")</span></details>" : "") + "</li>";
    });
    return "<h3>" + (scn === "C06" ? "Version-fencing timeline (real timestamps)" : "Timeline (real timestamps)") + "</h3>" + verdict + '<ol class="cv-steps">' + items.join("") + "</ol>";
  }

  function phasesHtml(res) {
    var ph = layersOf(res); if (!ph.length) return '<p class="chart-empty">No measured phase.</p>';
    return tbl([{ t: "Phase" }, { t: "Reads", num: true }, { t: "L0 hit", num: true }, { t: "L1 hit", num: true }, { t: "L2 hit", num: true }, { t: "Coalesced", num: true }, { t: "Metadata loads", num: true }, { t: "Seat loads", num: true }, { t: "DB table scans", num: true }, { t: "Requests", num: true }, { t: "P50 ms", num: true }, { t: "P95 ms", num: true }, { t: "P99 ms", num: true }, { t: "5xx / timeouts", num: true }],
      ph.map(function (p) { var d = p.delta, c = p.client || {}, l = c.latencyMs || {}; return [p.label, d.reads.total, d.layers.l0.hit, d.reads.l1, d.reads.l2, d.reads.coalesced, d.origin.detail, d.origin.seats, p.dbScans, c.requests, l.p50, l.p95, l.p99, c.infrastructureErrors]; }));
  }

  /* ---------- the view ---------- */
  function create(root, opts) {
    opts = opts || {};
    var scn = opts.scenarioId;
    root.classList.add("rv", "cv");
    root.innerHTML = '<div class="cv-prov-host"></div>' +
      '<section class="rv-sec" aria-labelledby="cv-h-flow"><h2 id="cv-h-flow">Four-layer read path</h2><div class="cv-phase-pick"></div><div class="cv-flow-host"></div>' +
      '<div class="cv-legend"><span><i style="background:#44546a"></i>Illustrative: boxes, arrows and layer names (architecture)</span><span><i style="background:#56d364"></i>Measured: the numbers inside (counter differences of the selected phase)</span><span><i style="background:#ff9f1a"></i>Recorded: the same figures when a stored run is replayed</span></div></section>' +
      '<section class="rv-sec" aria-labelledby="cv-h-kpi"><h2 id="cv-h-kpi">Key metrics <span class="muted small" id="cv-kpi-src"></span></h2><div class="kpi-grid"></div></section>' +
      '<section class="rv-sec cv-special-sec" aria-labelledby="cv-h-sp"><h2 id="cv-h-sp">Results</h2><div class="cv-special"></div></section>' +
      '<section class="rv-sec rv-inv" aria-labelledby="cv-h-inv"><h2 id="cv-h-inv">Invariant verification</h2><div class="inv-wrap"></div></section>' +
      '<section class="rv-sec" aria-labelledby="cv-h-ph"><h2 id="cv-h-ph">Measured phases</h2><div class="cv-phases"></div></section>' +
      '<section class="rv-sec" aria-labelledby="cv-h-ev"><h2 id="cv-h-ev">Verification evidence</h2><div class="evidence"></div></section>' +
      '<section class="rv-sec" aria-labelledby="cv-h-ex"><h2 id="cv-h-ex">Technical explanation</h2><div class="explain"></div></section>';
    var q = function (s) { return root.querySelector(s); };
    var prov = q(".cv-prov-host"), pick = q(".cv-phase-pick"), flowHost = q(".cv-flow-host"), kpiGrid = q(".kpi-grid"), kpiSrc = q("#cv-kpi-src"), special = q(".cv-special"), invWrap = q(".inv-wrap"), phasesEl = q(".cv-phases"), evidence = q(".evidence"), explain = q(".explain");
    var picked = "", lastModel = null, builtKey = null;

    function provenance(m) {
      var cls, text;
      if (m.live === false) { cls = "recorded"; text = "<b>RECORDED RUN, NOT LIVE.</b> Every figure below was measured when this run executed (date, commit and environment are in the banner above and in the evidence section)."; }
      else if (m.running) { cls = "live"; text = "<b>LIVE.</b> The numbers are the counters of this run so far (difference since the run started, summed over the replicas). Latency percentiles and the verdict appear after verification."; }
      else if (m.result) { cls = "measured"; text = "<b>MEASURED.</b> The result of the run that just finished, stored in perf-lab/results. Every figure is a before/after difference per replica, never a process total."; }
      else { cls = ""; text = "<b>NOT RUN YET.</b> Only the architecture diagram (illustrative) is shown. No number appears until an experiment is run; nothing is simulated."; }
      prov.innerHTML = '<div class="cv-prov ' + cls + '" role="note">' + text + "</div>";
    }

    function dataFor(m) {
      var res = m.result, live = m.kpis && m.kpis.cacheLive;
      if (res && res.cache && res.cache.phases && res.cache.phases.length) {
        var ph = res.cache.phases, sel = ph.filter(function (p) { return p.label === picked; })[0] || headline(res);
        return { d: sel.delta, caption: (m.live === false ? "RECORDED · " : "MEASURED · ") + sel.label, kind: m.live === false ? "recorded" : "measured", phases: ph, selLabel: sel.label };
      }
      if (live && m.running) return { d: Object.assign({ negativeHits: null }, live), caption: "LIVE · counters since the run started", kind: "live", phases: [], selLabel: "" };
      return { d: null, caption: "illustrative only · no measurement", kind: "none", phases: [], selLabel: "" };
    }

    function renderFlow(m) {
      var dd = dataFor(m);
      u.clear(pick);
      if (dd.phases.length > 1) {
        var sel = h2("select", { "aria-label": "Phase shown in the diagram" });
        dd.phases.forEach(function (p) { var o = document.createElement("option"); o.value = p.label; o.textContent = p.label; sel.appendChild(o); });
        sel.value = dd.selLabel;
        sel.addEventListener("change", function () { picked = sel.value; renderFlow(lastModel); });
        var lab = document.createElement("label"); lab.appendChild(document.createTextNode("Phase shown: ")); lab.appendChild(sel); pick.appendChild(lab);
      }
      flowHost.innerHTML = flowSvg(dd.d, dd.caption);
    }
    function h2(tag, attrs) { var e = document.createElement(tag); Object.keys(attrs || {}).forEach(function (k) { e.setAttribute(k, attrs[k]); }); return e; }

    function renderKpis(m) {
      var res = m.result, k, src;
      if (res && res.kpis && Object.keys(res.kpis).length) { k = res.kpis; src = "(headline phase: " + ((res.cache && res.cache.headline) || NA) + ")"; }
      else if (m.running && m.kpis && m.kpis.cacheLive) { k = liveKpis(m.kpis.cacheLive); src = "(live, since the run started)"; }
      else { k = {}; src = "(no measurement yet)"; }
      kpiSrc.textContent = src;
      kpiGrid.innerHTML = KPIS.map(function (d) {
        var v = k[d[0]];
        return '<div class="kpi' + (v == null ? " kpi-na" : "") + '" title="' + esc(d[3]) + '"><div class="kpi-label">' + esc(d[1]) + '</div><div class="kpi-value">' + esc(f(d[2], v)) + "</div></div>";
      }).join("");
    }

    function renderSpecial(m) {
      var res = m.result;
      if (!res || !res.cache) { special.innerHTML = '<p class="muted">' + esc(m.running ? "Scenario-specific results appear when the run finishes." : "Run the experiment to see its comparison, timeline and per-replica evidence here.") + "</p>"; return; }
      var c = res.cache, o = [];
      if (res.summary) o.push('<p class="lead">' + esc(res.summary) + "</p>");
      o.push(comparisonHtml(scn, c));
      if (scn === "C09" && c.runs && c.runs.length) {
        o.push("<h3>Every measured trial (none omitted)</h3>" + tbl([{ t: "Trial" }, { t: "Configuration" }, { t: "req/s", num: true }, { t: "P50 ms", num: true }, { t: "P95 ms", num: true }, { t: "P99 ms", num: true }, { t: "Failed", num: true }, { t: "Metadata loads", num: true }, { t: "Seat loads", num: true }, { t: "DB scans", num: true }, { t: "CPU % avg", num: true }, { t: "Mem MiB", num: true }, { t: "Hikari active max", num: true }],
          c.runs.map(function (t) { return [t.trial, t.variant, t.rps, t.p50, t.p95, t.p99, t.failed, t.originDetail, t.originSeats, t.dbScans, t.cpuAvg, t.memMaxMiB, t.hikariActiveMax]; })));
        if (c.extra && c.extra.c09) o.push("<p class=\"muted\">Measured database load reduction (total group_events statements, medians): " + imprHtml(c.extra.c09.databaseLoadReductionPct, "fewer statements") + ". Target: <code>" + esc(c.extra.c09.target || "") + "</code>; warm-ups: " + esc(JSON.stringify(c.extra.c09.warmups || [])) + "</p>");
      }
      if (scn === "C11" && c.extra && c.extra.c11 && c.extra.c11.attempts) o.push("<h3>Attempts (a discarded attempt is one where replica-2's own relay delivered the invalidation)</h3>" + tbl([{ t: "Sweep" }, { t: "Attempt", num: true }, { t: "Valid" }, { t: "Replica-2 fresh after (ms)", num: true }, { t: "Reason" }], c.extra.c11.attempts.map(function (a) { return [a.sweep ? "ON" : "OFF", a.attempt, a.valid ? "yes" : "no", a.replica2FreshMs, a.reason]; })));
      if (scn === "C08" || scn === "C12") { /* comparison / invariants carry the numbers */ }
      o.push(timelineHtml(scn, res));
      o.push(replicasHtml(res));
      special.innerHTML = o.join("");
    }

    function renderInv(m) {
      var res = m.result, rows = res && res.invariants, head = "";
      if (rows && rows.length) {
        var cnt = { PASS: 0, FAIL: 0, INCONCLUSIVE: 0, "NOT RUN": 0 };
        rows.forEach(function (r) { if (cnt[r.result] != null) cnt[r.result]++; });
        head = '<div class="inv-summary">Run result: ' + u.badgeHtml(res.status) + ' <span class="inv-counts">' + rows.length + " invariants: " + cnt.PASS + " PASS, " + cnt.FAIL + " FAIL, " + cnt.INCONCLUSIVE + " INCONCLUSIVE, " + cnt["NOT RUN"] + " NOT RUN</span></div>";
      } else if (m.running) { head = '<p class="muted">Invariants are verified when the run reaches VERIFYING. Until then they are pending, not passed.</p>'; rows = ((m.meta && m.meta.invariants) || []).map(function (i) { return { id: i.id, name: i.name, expected: i.expected, observed: null, result: "PENDING", source: null, at: null }; }); }
      else { head = '<p class="muted">Expected invariants of this scenario; they are evaluated against the counters, the replicas\' state, PostgreSQL and the HTTP answers after a run.</p>'; rows = ((m.meta && m.meta.invariants) || []).map(function (i) { return { id: i.id, name: i.name, expected: i.expected, observed: null, result: "NOT RUN", source: null, at: null }; }); }
      var gaps = (res && res.measurementGaps) || [], blocked = res && res.blocked, gh = "";
      if (blocked) gh += '<div class="notice warn"><b>Run blocked:</b> ' + esc(u.fmtAny(blocked.reason || blocked)) + "</div>";
      if (gaps.length) gh += '<div class="notice warn"><b>Measurements that could not be collected (why a run is INCONCLUSIVE rather than PASS):</b><ul>' + gaps.map(function (x) { return "<li>" + esc(u.redact(x)) + "</li>"; }).join("") + "</ul></div>";
      invWrap.innerHTML = head + '<div class="table-scroll"><table class="inv-table"><thead><tr><th scope="col">Assertion</th><th scope="col">Expected condition</th><th scope="col">Observed result</th><th scope="col">Result</th><th scope="col">Evidence source</th><th scope="col">Verified at</th></tr></thead><tbody>' +
        rows.map(function (r) {
          return '<tr class="inv-' + esc(String(r.result).toLowerCase().replace(/ /g, "")) + '"><th scope="row">' + esc(r.name || r.id) + "</th><td>" + esc(u.fmtAny(r.expected)) + '</td><td class="obs">' + (r.observed == null ? '<span class="na">' + NA + "</span>" : esc(u.fmtAny(r.observed))) + "</td><td>" + u.badgeHtml(r.result) + "</td><td>" + (r.source ? esc(r.source) : '<span class="na">' + NA + "</span>") + '</td><td class="mono">' + (r.at ? esc(u.fmtTime(r.at)) : '<span class="na">' + NA + "</span>") + "</td></tr>";
        }).join("") + "</tbody></table></div>" + gh;
    }

    function renderEvidence(m) {
      var r = m.result;
      if (!r) { evidence.innerHTML = '<p class="muted">' + (m.running ? "Evidence is assembled when the run ends." : "No run loaded.") + "</p>" + logHtml(m); return; }
      var env = r.environment || {}, st = env.stack || {}, c = r.cache || {}, o = [];
      o.push('<div class="ev-grid">');
      o.push('<div class="ev-box"><h3>Run</h3>' + kv([["Run id", r.runId], ["Scenario", (r.scenario && r.scenario.id + " " + r.scenario.title) || NA], ["Status", r.status], ["Started", u.fmtTime(r.startedAt)], ["Duration", u.fmtDuration(r.durationMs)], ["Git commit", r.git && r.git.commit], ["Git branch", r.git && r.git.branch], ["Working tree dirty", r.git && r.git.dirty], ["App version", r.app && r.app.version]]) + "</div>");
      o.push('<div class="ev-box"><h3>Environment and topology</h3>' + kv([["OS / arch", (env.os || NA) + " " + (env.arch || "")], ["CPU", env.cpu], ["CPUs / memory GiB", env.cpus + " / " + env.memoryGiB], ["Docker CPUs / memory GiB", (env.docker && env.docker.cpus) + " / " + (env.docker && env.docker.memoryGiB)],
        ["Replicas", (c.replicas || []).map(function (x) { return x.name + " " + x.url + (x.up ? " up" : " down"); }).join("; ")], ["Containers", (st.activityContainers || []).map(function (x) { return x.name + " (" + x.ports + ")"; }).join("; ")],
        ["Java", st.java], ["JVM options", st.jvmOptions], ["Spring Boot", st.springBoot], ["Caffeine", st.caffeine], ["Lettuce", st.lettuce], ["Micrometer", st.micrometer], ["Redis", st.redis], ["PostgreSQL", st.postgres], ["Image", st.image && (st.image.id + " built " + st.image.created)]]) + "</div>");
      o.push('<div class="ev-box"><h3>Configuration</h3>' + kv(Object.keys(r.config || {}).map(function (k) { return [k, r.config[k]]; })) + "</div>");
      var h = r.http || {};
      o.push('<div class="ev-box"><h3>Client-side HTTP</h3>' + kv([["Requests (lab client)", h.total], ["By status", h.byStatus && JSON.stringify(h.byStatus)], ["Infrastructure errors", h.infrastructureErrors]]) + "</div>");
      o.push("</div>");
      var dbs = (c.phases || []).filter(function (p) { return p.db; });
      if (dbs.length) o.push("<h3>Database-side evidence per phase</h3>" + tbl([{ t: "Phase" }, { t: "Result" }, { t: "Note" }], dbs.map(function (p) { return [p.label, { html: u.badgeHtml(p.db.result) }, p.db.note]; })));
      if (c.notes && c.notes.length) o.push("<h3>Observations</h3>" + list(c.notes));
      if ((r.limitations || []).length) o.push("<h3>Limitations of this run</h3>" + list(r.limitations));
      o.push(logHtml(m));
      evidence.innerHTML = o.join("");
    }
    function logHtml(m) {
      var log = (m.result && m.result.log) || m.log || []; if (!log.length) return "";
      var lines = log.slice(-300).map(function (l) { return (typeof l === "string" ? "" : (l.level ? "[" + l.level + "] " : "")) + u.redact(typeof l === "string" ? l : l.message); });
      return '<details class="log"><summary>Run log (' + log.length + " lines, secrets redacted)</summary><pre>" + esc(lines.join("\n")) + "</pre></details>";
    }

    function renderExplain(m) {
      var meta = m.meta || {}, key = scn + (m.result ? m.result.runId : "");
      if (builtKey === key) return; builtKey = key;
      var o = [];
      o.push('<div class="ex-grid"><div><h3>What this experiment tests</h3><p>' + esc(meta.summary || "") + "</p><h3>Technical concepts</h3>" + list(meta.concepts || []) + "</div>" +
        '<div><h3>How to read the numbers</h3><ul><li>Counters of a replica are cumulative since it started; every figure here is the <b>difference between a snapshot before and one after</b> the phase.</li><li>"Metadata load" = one statement sent to PostgreSQL for the event; the seat count (registeredCount) is cached separately for 1 s and is reported apart.</li><li>PostgreSQL remains the source of truth; admission never reads this cache.</li><li>Staleness is bounded, not zero: see C07 and C11.</li></ul></div></div>');
      o.push('<div class="ex-grid"><div><h3>Source files</h3>' + codeList(meta.sourceFiles) + "</div><div><h3>Related tests</h3>" + codeList(meta.tests) + "</div></div>");
      var lim = (meta.limitations || []).concat((m.result && m.result.limitations) || []); lim = lim.filter(function (x, i) { return lim.indexOf(x) === i; });
      o.push("<h3>Limitations</h3>" + (lim.length ? list(lim) : '<p class="muted">None supplied.</p>'));
      explain.innerHTML = o.join("");
    }

    function renderAll(m) {
      lastModel = m; provenance(m); renderFlow(m); renderKpis(m); renderSpecial(m); renderInv(m); phasesEl.innerHTML = m.result && m.result.cache ? phasesHtml(m.result) : '<p class="muted">Measured phases appear after the run.</p>'; renderEvidence(m); renderExplain(m);
    }
    return {
      update: function (m) { renderAll(m); },
      updateLive: function (m) { lastModel = m; provenance(m); renderFlow(m); renderKpis(m); },
      updateInvariants: function (m) { renderInv(m); }
    };
  }

  PL.cv = { create: create, pctChange: pctChange };
})();
