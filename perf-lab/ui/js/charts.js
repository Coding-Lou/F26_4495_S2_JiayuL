/* Hand-written SVG chart helpers: line / step / area, grouped horizontal bars, stacked bars over time,
 * event timeline. No dependencies. Every label is escaped. A chart with no data says
 * "Not measured in this run". Nothing here interpolates or reconstructs missing values. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u;
  var esc = u.esc;

  var C = {
    blue: "#6cb6ff", orange: "#ffb04d", green: "#56d364", pink: "#f778ba", yellow: "#e3c94a",
    cyan: "#39d0d8", red: "#ff7b72", purple: "#b392f0", gray: "#9aa7b4"
  };
  var SVGNS = "http://www.w3.org/2000/svg";

  /* ---------- tooltip (one shared element) ---------- */
  var tipEl = null;
  function tip() {
    if (!tipEl) {
      tipEl = document.createElement("div");
      tipEl.className = "chart-tip"; tipEl.setAttribute("role", "tooltip"); tipEl.hidden = true;
      document.body.appendChild(tipEl);
    }
    return tipEl;
  }
  function showTip(html, cx, cy) {
    var t = tip(); t.innerHTML = html; t.hidden = false;
    var w = t.offsetWidth, hh = t.offsetHeight;
    var x = cx + 16, y = cy + 14;
    if (x + w > window.innerWidth - 8) x = cx - w - 16;
    if (y + hh > window.innerHeight - 8) y = cy - hh - 14;
    t.style.left = Math.max(4, x) + "px"; t.style.top = Math.max(4, y) + "px";
  }
  function hideTip() { if (tipEl) tipEl.hidden = true; }

  /* ---------- scales ---------- */
  function niceStep(range, count) {
    var raw = range / Math.max(1, count);
    var mag = Math.pow(10, Math.floor(Math.log10(raw)));
    var n = raw / mag;
    var nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
    return nice * mag;
  }
  function niceTicks(min, max, count) {
    if (!(max > min)) { max = min + 1; }
    var step = niceStep(max - min, count);
    var start = Math.floor(min / step) * step, end = Math.ceil(max / step) * step;
    var ticks = [];
    for (var v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v / step * 1e6) / 1e6 * step);
    return { ticks: ticks, min: start, max: end, step: step };
  }
  function fmtTick(v, unit) {
    var a = Math.abs(v), s;
    if (a >= 1e6) s = (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + "M";
    else if (a >= 1e4) s = (v / 1e3).toFixed(0) + "k";
    else if (a >= 1000) s = (v / 1e3).toFixed(1).replace(/\.0$/, "") + "k";
    else if (Number.isInteger(v)) s = String(v);
    else s = String(Math.round(v * 100) / 100);
    return unit ? s + " " + unit : s;
  }
  function fmtVal(v, unit) {
    if (!u.isNum(v)) return u.NA;
    var s = Math.abs(v) >= 100 || Number.isInteger(v) ? Math.round(v).toLocaleString("en-US") : v.toFixed(2);
    return unit ? s + " " + unit : s;
  }

  /* ---------- shared pieces ---------- */
  function legendHtml(items) {
    return '<ul class="legend" aria-label="Legend">' + items.map(function (s) {
      var dash = s.dash ? ' stroke-dasharray="' + s.dash + '"' : "";
      var sw = s.kind === "bar"
        ? '<svg width="22" height="12" aria-hidden="true"><rect x="1" y="1" width="20" height="10" rx="2" fill="' + s.color + '"/></svg>'
        : '<svg width="30" height="12" aria-hidden="true"><line x1="1" y1="6" x2="29" y2="6" stroke="' + s.color + '" stroke-width="3"' + dash + "/></svg>";
      return "<li>" + sw + "<span>" + esc(s.name) + "</span></li>";
    }).join("") + "</ul>";
  }
  function emptyHtml(msg) { return '<div class="chart-empty" role="note">' + esc(msg || "Not measured in this run") + "</div>"; }

  /* ---------- line / step / area ---------- */
  function lineChart(spec, W) {
    var series = (spec.series || []).filter(function (s) { return s.points && s.points.length; });
    var any = series.some(function (s) { return s.points.some(function (p) { return u.isNum(p[1]); }); });
    if (!any) return emptyHtml(spec.empty);
    var H = spec.height || 300, m = { l: 70, r: 18, t: 14, b: 50 };
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    var xs = [], ymin = Infinity, ymax = -Infinity;
    series.forEach(function (s) { s.points.forEach(function (p) {
      xs.push(p[0]); if (u.isNum(p[1])) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
    }); });
    (spec.hlines || []).forEach(function (l) { if (u.isNum(l.y)) { ymin = Math.min(ymin, l.y); ymax = Math.max(ymax, l.y); } });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    if (x1 === x0) { x1 = x0 + 1; }
    var lo = spec.yMin != null ? spec.yMin : Math.min(0, ymin);
    var hi = spec.yMax != null ? spec.yMax : (ymax <= lo ? lo + 1 : ymax * 1.08);
    var yt = niceTicks(lo, hi, 5);
    var xmin = x0, xmax = x1;
    function X(v) { return m.l + (v - xmin) / (xmax - xmin) * pw; }
    function Y(v) { return m.t + ph - (v - yt.min) / (yt.max - yt.min) * ph; }

    var out = ['<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(spec.aria || spec.yLabel || "Chart") + '">'];
    yt.ticks.forEach(function (t) {
      var y = Y(t);
      out.push('<line class="grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y + '" y2="' + y + '"/>');
      out.push('<text class="tick" x="' + (m.l - 8) + '" y="' + (y + 5) + '" text-anchor="end">' + esc(fmtTick(t, "")) + "</text>");
    });
    var xtk = niceTicks(xmin, xmax, Math.max(3, Math.min(8, Math.floor(pw / 90)))).ticks.filter(function (t) { return t >= xmin - 1e-9 && t <= xmax + 1e-9; });
    xtk.forEach(function (t) {
      var x = X(t);
      out.push('<line class="grid grid-v" x1="' + x + '" x2="' + x + '" y1="' + m.t + '" y2="' + (m.t + ph) + '"/>');
      out.push('<text class="tick" x="' + x + '" y="' + (m.t + ph + 20) + '" text-anchor="middle">' + esc(fmtTick(t, "")) + "</text>");
    });
    out.push('<line class="axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + (m.t + ph) + '" y2="' + (m.t + ph) + '"/>');
    out.push('<line class="axis" x1="' + m.l + '" x2="' + m.l + '" y1="' + m.t + '" y2="' + (m.t + ph) + '"/>');
    out.push('<text class="axis-title" x="' + (m.l + pw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(spec.xLabel || "Time since run start (s)") + "</text>");
    out.push('<text class="axis-title" transform="translate(16 ' + (m.t + ph / 2) + ') rotate(-90)" text-anchor="middle">' + esc(spec.yLabel || "") + "</text>");

    (spec.hlines || []).forEach(function (l) {
      if (!u.isNum(l.y)) return;
      var y = Y(l.y);
      out.push('<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y + '" y2="' + y + '" stroke="' + (l.color || C.gray) + '" stroke-width="2" stroke-dasharray="3 6"/>');
      out.push('<text class="hline-label" x="' + (W - m.r - 4) + '" y="' + (y - 6) + '" text-anchor="end">' + esc(l.label) + "</text>");
    });
    (spec.markers || []).forEach(function (mk, i) {
      if (!u.isNum(mk.x) || mk.x < xmin || mk.x > xmax) return;
      var x = X(mk.x);
      out.push('<line x1="' + x + '" x2="' + x + '" y1="' + m.t + '" y2="' + (m.t + ph) + '" stroke="' + C.purple + '" stroke-width="2" stroke-dasharray="6 4"/>');
      out.push('<text class="marker-label" x="' + (x + 4) + '" y="' + (m.t + 14 + (i % 3) * 16) + '">' + esc(mk.label) + "</text>");
    });

    series.forEach(function (s) {
      var segs = [], cur = [];
      s.points.forEach(function (p) {
        if (u.isNum(p[1])) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; }
      });
      if (cur.length) segs.push(cur);
      segs.forEach(function (seg) {
        var d = "";
        seg.forEach(function (p, i) {
          var x = X(p[0]), y = Y(p[1]);
          if (i === 0) d += "M" + x + " " + y;
          else d += s.step ? "H" + x + "V" + y : "L" + x + " " + y;
        });
        if (s.area && seg.length > 1) {
          out.push('<path d="' + d + "V" + Y(Math.max(yt.min, 0)) + "H" + X(seg[0][0]) + 'Z" fill="' + s.color + '" fill-opacity="0.16" stroke="none"/>');
        }
        if (seg.length > 1) out.push('<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="2.5" stroke-linejoin="round"' + (s.dash ? ' stroke-dasharray="' + s.dash + '"' : "") + "/>");
        if (seg.length <= 40) seg.forEach(function (p) { out.push('<circle cx="' + X(p[0]) + '" cy="' + Y(p[1]) + '" r="3.5" fill="' + s.color + '"/>'); });
      });
    });
    out.push('<line class="cross" x1="0" x2="0" y1="' + m.t + '" y2="' + (m.t + ph) + '" visibility="hidden"/>');
    out.push('<rect class="hit" x="' + m.l + '" y="' + m.t + '" width="' + pw + '" height="' + ph + '" fill="transparent"/>');
    out.push("</svg>");

    var uniqX = Array.from(new Set(xs)).sort(function (a, b) { return a - b; });
    var meta = { m: m, pw: pw, X: X, xmin: xmin, xmax: xmax, xs: uniqX, series: series, unit: spec.unit, xUnit: spec.xUnit || "s" };
    return { html: legendHtml(series.map(function (s) { return { name: s.name, color: s.color, dash: s.dash }; })) + '<div class="svg-wrap">' + out.join("") + "</div>", meta: meta, kind: "line" };
  }
  function wireLine(container, r) {
    var svg = container.querySelector("svg.chart-svg"); if (!svg) return;
    var hit = svg.querySelector(".hit"), cross = svg.querySelector(".cross"), meta = r.meta;
    function move(ev) {
      var rect = svg.getBoundingClientRect();
      var px = (ev.clientX - rect.left) * (svg.viewBox.baseVal.width / rect.width);
      var xv = meta.xmin + (px - meta.m.l) / meta.pw * (meta.xmax - meta.xmin);
      var best = meta.xs[0], bd = Infinity;
      meta.xs.forEach(function (x) { var d = Math.abs(x - xv); if (d < bd) { bd = d; best = x; } });
      var cx = meta.X(best);
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      var rows = meta.series.map(function (s) {
        var p = null; s.points.forEach(function (q) { if (q[0] === best) p = q; });
        var val = p ? p[1] : null;
        return '<div class="tip-row"><span class="tip-sw" style="background:' + s.color + '"></span>' + esc(s.name) + ': <b>' + esc(fmtVal(val, meta.unit)) + "</b></div>";
      }).join("");
      showTip('<div class="tip-h">t = ' + esc(String(Math.round(best * 10) / 10)) + " " + esc(meta.xUnit) + "</div>" + rows, ev.clientX, ev.clientY);
    }
    function leave() { cross.setAttribute("visibility", "hidden"); hideTip(); }
    hit.addEventListener("pointermove", move); hit.addEventListener("pointerleave", leave);
  }

  /* ---------- grouped horizontal bars ---------- */
  /* spec: { categories:[label], series:[{name,color,values:[number|null]}], unit, colors?:[per category colours when 1 series] } */
  function barChart(spec, W) {
    var cats = spec.categories || [], series = spec.series || [];
    var any = series.some(function (s) { return (s.values || []).some(u.isNum); });
    if (!cats.length || !any) return emptyHtml(spec.empty);
    var gh = 22, gap = 5, catGap = 14, nS = series.length;
    var labelW = Math.min(230, Math.max(70, Math.max.apply(null, cats.map(function (c) { return String(c).length; })) * 8.6 + 10));
    var m = { l: labelW + 12, r: 90, t: 8, b: 40 };
    var rowH = nS * gh + (nS - 1) * 2 + catGap;
    var H = m.t + m.b + cats.length * rowH;
    var pw = W - m.l - m.r;
    var max = 0; series.forEach(function (s) { s.values.forEach(function (v) { if (u.isNum(v)) max = Math.max(max, v); }); });
    var t = niceTicks(0, max <= 0 ? 1 : max * 1.02, 5);
    function X(v) { return m.l + v / t.max * pw; }
    var out = ['<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(spec.aria || "Bar chart") + '">'];
    t.ticks.forEach(function (v) {
      var x = X(v);
      out.push('<line class="grid grid-v" x1="' + x + '" x2="' + x + '" y1="' + m.t + '" y2="' + (H - m.b) + '"/>');
      out.push('<text class="tick" x="' + x + '" y="' + (H - m.b + 20) + '" text-anchor="middle">' + esc(fmtTick(v, "")) + "</text>");
    });
    out.push('<text class="axis-title" x="' + (m.l + pw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(spec.xLabel || spec.unit || "") + "</text>");
    cats.forEach(function (c, ci) {
      var y0 = m.t + ci * rowH + catGap / 2;
      out.push('<text class="cat-label" x="' + (m.l - 10) + '" y="' + (y0 + (nS * gh) / 2 + 5) + '" text-anchor="end">' + esc(c) + "</text>");
      series.forEach(function (s, si) {
        var v = s.values[ci], y = y0 + si * (gh + 2);
        var col = (spec.colors && nS === 1 && spec.colors[ci]) || s.color;
        if (u.isNum(v)) {
          var w = Math.max(v > 0 ? 2 : 0, X(v) - m.l);
          out.push('<rect class="bar" data-c="' + ci + '" data-s="' + si + '" x="' + m.l + '" y="' + y + '" width="' + w + '" height="' + gh + '" rx="2" fill="' + col + '"/>');
          out.push('<text class="bar-val" x="' + (m.l + w + 8) + '" y="' + (y + gh / 2 + 5) + '">' + esc(fmtVal(v, "")) + "</text>");
        } else {
          out.push('<text class="bar-na" x="' + (m.l + 8) + '" y="' + (y + gh / 2 + 5) + '">N/A (not measured)</text>');
        }
      });
    });
    out.push('<line class="axis" x1="' + m.l + '" x2="' + m.l + '" y1="' + m.t + '" y2="' + (H - m.b) + '"/>');
    out.push("</svg>");
    var leg = nS > 1 ? legendHtml(series.map(function (s) { return { name: s.name, color: s.color, kind: "bar" }; })) : "";
    return { html: leg + '<div class="svg-wrap">' + out.join("") + "</div>", kind: "bar", meta: { cats: cats, series: series, unit: spec.unit } };
  }
  function wireBar(container, r) {
    container.querySelectorAll(".bar").forEach(function (b) {
      b.addEventListener("pointermove", function (ev) {
        var ci = +b.dataset.c, si = +b.dataset.s, s = r.meta.series[si];
        showTip('<div class="tip-h">' + esc(r.meta.cats[ci]) + "</div>" + esc(s.name) + ': <b>' + esc(fmtVal(s.values[ci], r.meta.unit)) + "</b>", ev.clientX, ev.clientY);
      });
      b.addEventListener("pointerleave", hideTip);
    });
  }

  /* ---------- stacked bars over time ---------- */
  /* spec: { xs:[seconds], stacks:[{name,color,values:[number|null]}], yLabel, unit } */
  function stackedChart(spec, W) {
    var xs = spec.xs || [], stacks = spec.stacks || [];
    var any = stacks.some(function (s) { return s.values.some(u.isNum); });
    if (!xs.length || !any) return emptyHtml(spec.empty);
    var H = spec.height || 280, m = { l: 70, r: 18, t: 14, b: 50 };
    var pw = W - m.l - m.r, ph = H - m.t - m.b;
    var totals = xs.map(function (_, i) { return stacks.reduce(function (a, s) { return a + (u.isNum(s.values[i]) ? s.values[i] : 0); }, 0); });
    var yt = niceTicks(0, Math.max.apply(null, totals) * 1.05 || 1, 5);
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var step = xs.length > 1 ? pw / xs.length : pw;
    var bw = Math.max(2, Math.min(40, step - 1.5));
    function X(v) { return xs.length > 1 ? m.l + (v - x0) / (x1 - x0) * (pw - step) + step / 2 : m.l + pw / 2; }
    function Y(v) { return m.t + ph - v / yt.max * ph; }
    var out = ['<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(spec.aria || "Stacked bar chart") + '">'];
    yt.ticks.forEach(function (t) {
      out.push('<line class="grid" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + Y(t) + '" y2="' + Y(t) + '"/>');
      out.push('<text class="tick" x="' + (m.l - 8) + '" y="' + (Y(t) + 5) + '" text-anchor="end">' + esc(fmtTick(t, "")) + "</text>");
    });
    var xtk = niceTicks(x0, x1 === x0 ? x0 + 1 : x1, Math.max(3, Math.min(8, Math.floor(pw / 90)))).ticks.filter(function (t) { return t >= x0 && t <= x1; });
    xtk.forEach(function (t) { out.push('<text class="tick" x="' + X(t) + '" y="' + (m.t + ph + 20) + '" text-anchor="middle">' + esc(fmtTick(t, "")) + "</text>"); });
    xs.forEach(function (x, i) {
      var acc = 0;
      stacks.forEach(function (s) {
        var v = s.values[i]; if (!u.isNum(v) || v <= 0) return;
        out.push('<rect x="' + (X(x) - bw / 2) + '" y="' + Y(acc + v) + '" width="' + bw + '" height="' + (Y(acc) - Y(acc + v)) + '" fill="' + s.color + '"/>');
        acc += v;
      });
      out.push('<rect class="hitcol" data-i="' + i + '" x="' + (X(x) - Math.max(bw, step) / 2) + '" y="' + m.t + '" width="' + Math.max(bw, step) + '" height="' + ph + '" fill="transparent"/>');
    });
    out.push('<line class="axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + (m.t + ph) + '" y2="' + (m.t + ph) + '"/>');
    out.push('<line class="axis" x1="' + m.l + '" x2="' + m.l + '" y1="' + m.t + '" y2="' + (m.t + ph) + '"/>');
    out.push('<text class="axis-title" x="' + (m.l + pw / 2) + '" y="' + (H - 6) + '" text-anchor="middle">' + esc(spec.xLabel || "Time since run start (s)") + "</text>");
    out.push('<text class="axis-title" transform="translate(16 ' + (m.t + ph / 2) + ') rotate(-90)" text-anchor="middle">' + esc(spec.yLabel || "") + "</text>");
    out.push("</svg>");
    return { html: legendHtml(stacks.map(function (s) { return { name: s.name, color: s.color, kind: "bar" }; })) + '<div class="svg-wrap">' + out.join("") + "</div>", kind: "stacked", meta: { xs: xs, stacks: stacks, unit: spec.unit } };
  }
  function wireStacked(container, r) {
    container.querySelectorAll(".hitcol").forEach(function (b) {
      b.addEventListener("pointermove", function (ev) {
        var i = +b.dataset.i, rows = r.meta.stacks.map(function (s) {
          return '<div class="tip-row"><span class="tip-sw" style="background:' + s.color + '"></span>' + esc(s.name) + ': <b>' + esc(fmtVal(s.values[i], r.meta.unit)) + "</b></div>";
        }).join("");
        showTip('<div class="tip-h">t = ' + esc(String(Math.round(r.meta.xs[i] * 10) / 10)) + " s</div>" + rows, ev.clientX, ev.clientY);
      });
      b.addEventListener("pointerleave", hideTip);
    });
  }

  /* ---------- event timeline ---------- */
  /* spec: { events:[{t (ms), event}] } real recorded events only */
  function timelineChart(spec, W) {
    var ev = (spec.events || []).filter(function (e) { return u.isNum(e.t); });
    if (!ev.length) return emptyHtml(spec.empty);
    var rows = Math.min(4, ev.length), H = 70 + rows * 46, m = { l: 30, r: 30, t: 20, b: 30 };
    var pw = W - m.l - m.r;
    var t0 = Math.min.apply(null, ev.map(function (e) { return e.t; })), t1 = Math.max.apply(null, ev.map(function (e) { return e.t; }));
    if (t1 === t0) t1 = t0 + 1;
    function X(t) { return m.l + (t - t0) / (t1 - t0) * pw; }
    var axisY = H - m.b - 6;
    var out = ['<svg class="chart-svg" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(spec.aria || "Event timeline") + '">'];
    out.push('<line class="axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + axisY + '" y2="' + axisY + '"/>');
    niceTicks(t0 / 1000, t1 / 1000, 6).ticks.forEach(function (s) {
      if (s * 1000 < t0 - 1 || s * 1000 > t1 + 1) return;
      out.push('<text class="tick" x="' + X(s * 1000) + '" y="' + (axisY + 20) + '" text-anchor="middle">' + esc(fmtTick(s, "")) + " s</text>");
    });
    ev.forEach(function (e, i) {
      var x = X(e.t), lvl = i % rows, y = m.t + lvl * 46 + 14;
      out.push('<line x1="' + x + '" x2="' + x + '" y1="' + (y + 10) + '" y2="' + axisY + '" stroke="' + C.purple + '" stroke-width="2"/>');
      out.push('<circle cx="' + x + '" cy="' + axisY + '" r="6" fill="' + C.purple + '"/>');
      out.push('<circle cx="' + x + '" cy="' + y + '" r="12" fill="#1d1830" stroke="' + C.purple + '" stroke-width="2"/>');
      out.push('<text class="tl-label" x="' + x + '" y="' + (y + 5) + '" text-anchor="middle">' + (i + 1) + "</text>");
    });
    out.push("</svg>");
    var list = '<ol class="tl-list">' + ev.map(function (e) { return "<li><span class=\"mono\">+" + esc((e.t / 1000).toFixed(1)) + " s</span> " + esc(e.event) + "</li>"; }).join("") + "</ol>";
    return { html: '<div class="svg-wrap">' + out.join("") + "</div>" + list, kind: "timeline" };
  }

  /* ---------- mount ---------- */
  var builders = { line: lineChart, bar: barChart, stacked: stackedChart, timeline: timelineChart };
  var wirers = { line: wireLine, bar: wireBar, stacked: wireStacked };

  function render(container, force) {
    var st = container._chart; if (!st) return;
    if (!force && container.matches(":hover") && st.drawn) { st.dirty = true; return; }
    var W = Math.floor(container.clientWidth);
    if (W < 40) return;
    st.dirty = false;
    var r = builders[st.spec.type](st.spec, Math.max(300, W));
    hideTip();
    if (typeof r === "string") container.innerHTML = r;
    else { container.innerHTML = r.html; if (wirers[r.kind]) wirers[r.kind](container, r); }
    st.drawn = true; st.lastW = W;
  }
  function mount(container, spec) {
    container.classList.add("chart");
    container._chart = container._chart || { spec: spec };
    container._chart.spec = spec;
    if (!container._ro && window.ResizeObserver) {
      container._ro = new ResizeObserver(u.debounce(function () {
        if (container.isConnected && Math.abs(container.clientWidth - (container._chart.lastW || 0)) > 2) render(container, true);
      }, 120));
      container._ro.observe(container);
      container.addEventListener("pointerleave", function () { if (container._chart && container._chart.dirty) render(container, true); });
    }
    render(container, !!spec.force);
  }

  PL.charts = { mount: mount, colors: C, legendHtml: legendHtml, emptyHtml: emptyHtml, render: render };
})();
