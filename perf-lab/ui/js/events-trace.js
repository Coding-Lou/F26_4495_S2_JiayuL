/* Event Trace Timeline (21.3). Renders events.trace[] exactly as measured:
 *  - only stages with a measured `at` get a time and a position on the axis;
 *  - a stage with at null is listed as "not measured" with its note, never placed or interpolated;
 *  - intervals are shown only between neighbouring MEASURED stages (negative values are flagged, not clipped);
 *  - every stage states where its time comes from (`source`). Nothing is animated. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc;
  var NM = "not measured";

  function evc() { return PL.evc || { STAGE_LABEL: {}, STAGE_FAMILY: {}, FAMILY_COLOR: {} }; }
  function ms(at) { var t = Date.parse(at); return isNaN(t) ? null : t; }
  function stageName(s) { var l = evc().STAGE_LABEL[s.stage] || String(s.stage || "stage"); return l + (s.replica ? " (" + s.replica + ")" : ""); }
  function color(s) { var f = evc().STAGE_FAMILY[s.stage]; return evc().FAMILY_COLOR[f] || "#9aa7b4"; }
  function fmtRel(v) { return (v >= 0 ? "+" : "") + (Math.abs(v) >= 1000 ? (v / 1000).toFixed(2) + " s" : Math.round(v) + " ms"); }

  var SHORT = { business_tx_commit: "tx commit", outbox_row: "outbox row", cdc_captured: "CDC capture", kafka_record: "Kafka record", consumer_received: "consumer received", inbox_tx: "inbox tx", effect_committed: "effect committed", offset_ack: "offset ack", duplicate_rejected: "duplicate rejected", fence_advanced: "fence advanced", l1_invalidated: "L1 invalidated" };
  /* Horizontal strip: measured stages only. Labels take the first free slot above or below the axis. */
  function strip(measured, t0, t1, W) {
    var m = { l: 70, r: 70 }, pw = W - m.l - m.r, H = 190, axisY = 92, span = Math.max(1, t1 - t0);
    function X(t) { return t1 === t0 ? m.l + pw / 2 : m.l + (t - t0) / span * pw; }
    var o = ['<svg class="chart-svg et-strip" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="Measured stages of one traced event on a time axis. The table below lists every stage, including those not measured.">'];
    o.push('<line class="axis" x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + axisY + '" y2="' + axisY + '"/>');
    var ticks = 5;
    for (var i = 0; i <= ticks; i++) { var tt = t0 + span * i / ticks, x = X(tt); if (t1 === t0 && i) break; o.push('<line class="grid grid-v" x1="' + x + '" x2="' + x + '" y1="' + (axisY - 4) + '" y2="' + (axisY + 4) + '"/><text class="tick" x="' + x + '" y="' + (axisY + 18) + '" text-anchor="middle">' + esc(fmtRel(tt - t0)) + "</text>"); }
    var slots = [{ y: axisY - 24, last: -999 }, { y: axisY + 52, last: -999 }, { y: axisY - 52, last: -999 }, { y: axisY + 78, last: -999 }];
    measured.forEach(function (s, i) {
      var x = X(s.t), sl = null, k;
      for (k = 0; k < slots.length; k++) if (x - slots[k].last >= 112) { sl = slots[k]; break; }
      if (!sl) { sl = slots[i % slots.length]; }
      sl.last = x;
      var up = sl.y < axisY;
      o.push('<line x1="' + x + '" x2="' + x + '" y1="' + (up ? sl.y + 4 : axisY) + '" y2="' + (up ? axisY : sl.y - 12) + '" stroke="' + color(s) + '" stroke-width="1.5" stroke-dasharray="3 3"/>');
      o.push('<circle cx="' + x + '" cy="' + axisY + '" r="6" fill="' + color(s) + '"><title>' + esc(stageName(s) + " at " + s.at + " (" + (s.source || "source not stated") + ")") + "</title></circle>");
      o.push('<text class="et-lab" x="' + x + '" y="' + sl.y + '" text-anchor="middle">' + (i + 1) + ". " + esc((SHORT[s.stage] || stageName(s)) + (s.replica ? " " + s.replica : "")) + "</text>");
    });
    o.push("</svg>");
    return '<div class="svg-wrap">' + o.join("") + "</div>";
  }

  function one(tr, idx) {
    var stages = Array.isArray(tr && tr.stages) ? tr.stages : [];
    var rows = stages.map(function (s) { var t = s && s.at ? ms(s.at) : null; return { s: s || {}, t: t }; });
    var measured = rows.filter(function (r) { return r.t != null; }).map(function (r) { return Object.assign({ t: r.t }, r.s); });
    var t0 = measured.length ? Math.min.apply(null, measured.map(function (x) { return x.t; })) : null, t1 = measured.length ? Math.max.apply(null, measured.map(function (x) { return x.t; })) : null;
    var prev = null;
    var body = rows.map(function (r) {
      var s = r.s, name = esc(stageName(s)), srcTxt = s.source && s.source !== "unavailable" ? esc(s.source) : '<span class="na">source unavailable</span>';
      if (r.t == null) {
        return '<tr class="et-nm"><th scope="row">' + name + '</th><td colspan="2"><span class="et-nm-tag">' + NM + '</span></td><td>' + srcTxt + "</td><td>" + (s.note ? esc(s.note) : '<span class="na">no reason recorded</span>') + "</td></tr>";
      }
      var gap = prev == null ? null : r.t - prev; prev = r.t;
      var gapTxt = gap == null ? '<span class="na">first measured stage</span>' : (gap < 0 ? '<b class="et-neg">' + fmtRel(gap) + '</b> <span class="small">negative: clock skew or an ordering anomaly, shown as measured</span>' : fmtRel(gap) + ' <span class="small muted">since the previous measured stage</span>');
      return "<tr><th scope=\"row\">" + name + '</th><td class="mono">' + esc(u.fmtShortTime(s.at)) + "." + esc(String(s.at).slice(20, 23)) + ' <span class="small muted">' + fmtRel(r.t - t0) + "</span></td><td>" + gapTxt + "</td><td>" + srcTxt + "</td><td>" + (s.note ? esc(s.note) : "") + "</td></tr>";
    }).join("");
    var missing = rows.length - measured.length;
    var head = '<div class="et-head"><h3>' + esc(tr.label || "Trace " + (idx + 1)) + '</h3><span class="mono small muted">' + esc(tr.eventId || "no event id") + "</span>" + (missing ? ' <span class="et-nm-tag">' + missing + " of " + rows.length + " stages " + NM + "</span>" : "") + "</div>" + (tr.notes ? '<p class="muted small">' + esc(tr.notes) + "</p>" : "");
    var chart = measured.length ? strip(measured, t0, t1, 1000) : '<p class="chart-empty">No stage of this event was measured, so there is nothing to place on a time axis.</p>';
    return '<article class="et-card">' + head + chart + '<div class="table-scroll"><table class="data et-table"><thead><tr><th scope="col">Stage</th><th scope="col">Measured time</th><th scope="col">Interval</th><th scope="col">Time source</th><th scope="col">Note</th></tr></thead><tbody>' + body + "</tbody></table></div></article>";
  }

  /* trace: events.trace (array). Returns markup. */
  function html(trace) {
    if (!Array.isArray(trace) || !trace.length) return '<p class="chart-empty">No event was traced in this run (events.trace is empty). Nothing is drawn.</p>';
    return '<p class="muted">Each card is one traced synthetic event. A stage appears on the axis only if the lab observed a time for it; every stage names the clock it was read from. Intervals are differences of two observed timestamps, never estimates.</p>' + trace.map(one).join("");
  }

  PL.et = { html: html };
})();
