/* Fault Injection visualization (21.5): per-component state timelines (running / paused / stopped / degraded /
 * recovered / unknown) with the source that observed each state, markers for injected faults and alerts, and the
 * sampled series (consumer lag, retained WAL) as small line charts. Only recorded observations are drawn. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc, C = PL.charts.colors;

  function ms(x) { var t = x ? Date.parse(x) : NaN; return isNaN(t) ? null : t; }
  function colors() { return (PL.evc && PL.evc.STATE_COLORS) || {}; }
  function rel(t, t0) { var s = (t - t0) / 1000; return (s >= 0 ? "+" : "") + (Math.abs(s) >= 100 ? s.toFixed(0) : s.toFixed(1)) + " s"; }

  function extent(ev, run) {
    var all = [];
    function add(x) { var t = ms(x); if (t != null) all.push(t); }
    (ev.components || []).forEach(function (c) { (c.timeline || []).forEach(function (p) { add(p.at); }); });
    (ev.faultInjection || []).forEach(function (f) { add(f.at); add(f.recoveredAt); });
    (ev.alerts || []).forEach(function (a) { add(a.firedAt); add(a.resolvedAt); });
    (ev.series || []).forEach(function (s) { (s.points || []).forEach(function (p) { add(p && p[0]); }); });
    add(run && run.startedAt); add(run && run.endedAt);
    return all.length ? [Math.min.apply(null, all), Math.max.apply(null, all)] : null;
  }

  function lanes(ev, t0, t1) {
    var comps = (ev.components || []).filter(function (c) { return c && c.timeline && c.timeline.length; });
    var faults = (ev.faultInjection || []).filter(function (f) { return ms(f.at) != null; });
    var alerts = (ev.alerts || []).filter(function (a) { return ms(a.firedAt) != null; });
    var W = 1100, ml = 130, mr = 44, pw = W - ml - mr, span = Math.max(1, t1 - t0), top = 40, lh = 30;
    var H = top + comps.length * lh + (alerts.length ? 14 + alerts.length * 22 : 0) + 44;
    function X(t) { return ml + (t - t0) / span * pw; }
    var o = ['<svg class="chart-svg ef-lanes" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Observed component states over time, with injected faults and alerts. The tables below give the same information as text.">',
      '<defs><pattern id="ef-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="#26303b"/><line x1="0" y1="0" x2="0" y2="8" stroke="#9aa7b4" stroke-width="3"/></pattern></defs>'];
    for (var i = 0; i <= 6; i++) { var tt = t0 + span * i / 6, x = X(tt); o.push('<line class="grid grid-v" x1="' + x + '" x2="' + x + '" y1="' + (top - 6) + '" y2="' + (H - 34) + '"/><text class="tick" x="' + x + '" y="' + (H - 14) + '" text-anchor="middle">' + esc(rel(tt, t0)) + "</text>"); }
    comps.forEach(function (c, i) {
      var y = top + i * lh, tl = c.timeline.map(function (p) { return { t: ms(p.at), s: String(p.state || "unknown").toLowerCase(), by: p.observedBy }; }).filter(function (p) { return p.t != null; }).sort(function (a, b) { return a.t - b.t; });
      o.push('<text class="cat-label" x="' + (ml - 10) + '" y="' + (y + 18) + '" text-anchor="end">' + esc(c.component) + "</text>");
      o.push('<rect x="' + ml + '" y="' + (y + 3) + '" width="' + pw + '" height="22" rx="3" fill="#0b1218" stroke="#34414f"/>');
      tl.forEach(function (p, k) {
        var a = X(p.t), b = X(k + 1 < tl.length ? tl[k + 1].t : t1), wd = Math.max(2, b - a), col = colors()[p.s] || "#9aa7b4";
        o.push('<rect x="' + a + '" y="' + (y + 3) + '" width="' + wd + '" height="22" fill="' + (p.s === "unknown" ? "url(#ef-hatch)" : col) + '" fill-opacity="' + (p.s === "unknown" ? 1 : 0.85) + '" stroke="#0b0f14"><title>' + esc(c.component + ": " + p.s + " from " + rel(p.t, t0) + ", observed by " + (p.by || "unspecified source")) + "</title></rect>");
        if (wd > 62) o.push('<text class="ef-st" x="' + (a + 6) + '" y="' + (y + 18) + '">' + esc(p.s) + "</text>");
      });
    });
    var bottom = top + comps.length * lh;
    faults.forEach(function (f, i) {
      var x = X(ms(f.at));
      o.push('<line x1="' + x + '" x2="' + x + '" y1="' + (top - 8) + '" y2="' + bottom + '" stroke="#b392f0" stroke-width="2" stroke-dasharray="6 4"/><text class="marker-label" x="' + (x + 4) + '" y="' + (14 + (i % 2) * 14) + '">fault: ' + esc(f.component + " " + f.action).slice(0, 44) + "</text>");
      if (ms(f.recoveredAt) != null) { var xr = X(ms(f.recoveredAt)); o.push('<line x1="' + xr + '" x2="' + xr + '" y1="' + (top - 8) + '" y2="' + bottom + '" stroke="#39d0d8" stroke-width="2" stroke-dasharray="2 4"/><text class="marker-label" x="' + (xr + 4) + '" y="' + (bottom + 12) + '" style="fill:#7fe3e8">recovered: ' + esc(f.component) + "</text>"); }
    });
    alerts.forEach(function (a, i) {
      var y = bottom + 20 + i * 22, a0 = X(ms(a.firedAt)), open = ms(a.resolvedAt) == null, a1 = X(open ? t1 : ms(a.resolvedAt));
      o.push('<rect x="' + a0 + '" y="' + y + '" width="' + Math.max(3, a1 - a0) + '" height="14" rx="3" fill="#ff7b72" fill-opacity="' + (open ? 0.45 : 0.85) + '" stroke="#ff7b72" ' + (open ? 'stroke-dasharray="4 3"' : "") + '/><text class="ef-st" x="' + (a0 + 5) + '" y="' + (y + 11) + '" style="fill:#fff">' + esc(a.name) + (open ? " (not resolved)" : "") + "</text>");
    });
    o.push("</svg>");
    var leg = '<ul class="legend" aria-label="State colours">' + (PL.evc ? PL.evc.STATE_ORDER : []).map(function (s) { return '<li><svg width="22" height="12" aria-hidden="true"><rect x="1" y="1" width="20" height="10" rx="2" fill="' + (s === "unknown" ? "url(#ef-hatch)" : colors()[s]) + '" stroke="#34414f"/></svg><span>' + esc(s) + "</span></li>"; }).join("") + '<li><svg width="30" height="12" aria-hidden="true"><line x1="1" y1="6" x2="29" y2="6" stroke="#b392f0" stroke-width="3" stroke-dasharray="6 4"/></svg><span>injected fault</span></li><li><svg width="22" height="12" aria-hidden="true"><rect x="1" y="1" width="20" height="10" rx="2" fill="#ff7b72"/></svg><span>alert firing</span></li></ul>';
    return leg + '<div class="svg-wrap">' + o.join("") + "</div>";
  }

  function tables(ev, t0) {
    var o = [], comps = ev.components || [];
    if (comps.length) {
      o.push('<h3>Observed state changes</h3><div class="table-scroll"><table class="data"><thead><tr><th scope="col">Component</th><th scope="col">Time</th><th scope="col">Observed state</th><th scope="col">Observed by</th></tr></thead><tbody>' +
        comps.map(function (c) { return (c.timeline || []).map(function (p, i) { return "<tr><th scope=\"row\">" + (i ? "" : esc(c.component)) + '</th><td class="mono">' + (ms(p.at) != null ? esc(u.fmtShortTime(p.at)) + ' <span class="small muted">' + rel(ms(p.at), t0) + "</span>" : '<span class="na">not measured</span>') + '</td><td><span class="ef-dot" style="background:' + (colors()[String(p.state).toLowerCase()] || "#9aa7b4") + '"></span>' + esc(p.state) + "</td><td>" + (p.observedBy ? esc(p.observedBy) : '<span class="na">source not stated</span>') + "</td></tr>"; }).join("") + (c.note ? '<tr><td></td><td colspan="3" class="small muted">' + esc(c.note) + "</td></tr>" : ""); }).join("") + "</tbody></table></div>");
    }
    var f = ev.faultInjection || [];
    if (f.length) o.push('<h3>Declared and applied faults</h3><div class="table-scroll"><table class="data"><thead><tr><th scope="col">Component</th><th scope="col">Action</th><th scope="col">Injected at</th><th scope="col">Mechanism</th><th scope="col">Recovered at</th></tr></thead><tbody>' + f.map(function (x) { return "<tr><th scope=\"row\">" + esc(x.component) + "</th><td>" + esc(x.action) + '</td><td class="mono">' + (ms(x.at) != null ? esc(u.fmtShortTime(x.at)) : '<span class="na">not measured</span>') + "</td><td>" + esc(x.mechanism || "") + '</td><td class="mono">' + (ms(x.recoveredAt) != null ? esc(u.fmtShortTime(x.recoveredAt)) : '<span class="na">not observed</span>') + "</td></tr>"; }).join("") + "</tbody></table></div>");
    var al = ev.alerts || [];
    if (al.length) o.push('<h3>Alerts</h3><div class="table-scroll"><table class="data"><thead><tr><th scope="col">Alert</th><th scope="col">Fired</th><th scope="col">Resolved</th><th scope="col">Source</th></tr></thead><tbody>' + al.map(function (a) { return "<tr><th scope=\"row\">" + esc(a.name) + '</th><td class="mono">' + (ms(a.firedAt) != null ? esc(u.fmtShortTime(a.firedAt)) : '<b>did not fire</b>') + '</td><td class="mono">' + (ms(a.resolvedAt) != null ? esc(u.fmtShortTime(a.resolvedAt)) : (ms(a.firedAt) != null ? '<b class="et-neg">not resolved</b>' : '<span class="na">n/a</span>')) + "</td><td>" + esc(a.source || "") + "</td></tr>"; }).join("") + "</tbody></table></div>");
    return o.join("");
  }

  /* Fills `host`. Series charts are mounted after the markup is in place. */
  function mount(host, ev, run) {
    u.clear(host);
    var ex = ev && extent(ev, run);
    var hasAny = ev && ((ev.components || []).length || (ev.faultInjection || []).length || (ev.alerts || []).length || (ev.series || []).some(function (s) { return s.points && s.points.length; }));
    if (!hasAny || !ex) { host.innerHTML = '<p class="chart-empty">No component states, faults, alerts or series were recorded for this run, so nothing is drawn.</p>'; return; }
    var t0 = ex[0], t1 = ex[1] === ex[0] ? ex[0] + 1000 : ex[1];
    var box = document.createElement("div");
    box.innerHTML = ((ev.components || []).some(function (c) { return c.timeline && c.timeline.length; }) ? lanes(ev, t0, t1) : '<p class="muted">No component state timeline was recorded.</p>') + tables(ev, t0);
    host.appendChild(box);
    var series = (ev.series || []).filter(function (s) { return s && s.points && s.points.length; });
    if (series.length) {
      var grid = document.createElement("div"); grid.className = "chart-grid"; host.appendChild(grid);
      var colorOf = [C.blue, C.orange, C.green, C.pink];
      series.forEach(function (s, i) {
        var card = document.createElement("article"); card.className = "chart-card";
        card.innerHTML = "<h3>" + esc(s.name) + (s.unit ? " (" + esc(s.unit) + ")" : "") + '</h3><p class="chart-desc">Sampled by the lab. Source: ' + esc(s.source || "not stated") + '. Dashed purple lines mark injected faults.</p><div class="chart-host"></div>';
        grid.appendChild(card);
        var pts = s.points.map(function (p) { var t = ms(p && p[0]); return [t == null ? null : (t - t0) / 1000, typeof (p && p[1]) === "number" ? p[1] : null]; }).filter(function (p) { return p[0] != null; });
        var markers = (ev.faultInjection || []).filter(function (f) { return ms(f.at) != null; }).map(function (f) { return { x: (ms(f.at) - t0) / 1000, label: f.action }; });
        PL.charts.mount(card.querySelector(".chart-host"), { type: "line", height: 230, yLabel: s.unit || s.name, unit: s.unit || "", aria: s.name + " over time", series: [{ name: s.name, color: colorOf[i % 4], points: pts, step: true }], markers: markers, empty: "Not measured in this run" });
      });
    }
  }

  PL.ef = { mount: mount };
})();
