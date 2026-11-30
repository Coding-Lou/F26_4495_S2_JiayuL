/* Offline report renderer. Shared with the live UI: it reuses PL.rv, so a report shows exactly what the
 * replay view shows. Usage (after util.js, charts.js, content.js, resultview.js are loaded):
 *   renderReport(resultJson, document.getElementById("app"));
 * No network access; everything comes from the embedded result.json. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  function renderReport(result, rootEl) {
    var u = PL.u, esc = u.esc;
    rootEl.innerHTML = "";
    document.body.classList.add("report");
    var scn = result.scenario || {};
    document.title = "Performance Lab report " + (scn.id || "") + " " + (result.runId || "");
    var page = document.createElement("div"); page.className = "page report-page";
    page.appendChild(PL.rv.recordedBanner(result));
    var head = document.createElement("header"); head.className = "page-head";
    head.innerHTML = '<p class="eyebrow">' + esc(scn.id || "") + ' · offline report</p><h1>' + esc(scn.title || "Performance run") + "</h1>" +
      '<p class="lead">' + u.badgeHtml(result.status) + " recorded " + esc(u.fmtTime(result.startedAt)) + ", duration " + esc(u.fmtDuration(result.durationMs)) + "</p>";
    page.appendChild(head);
    var rv = document.createElement("div"); rv.className = "results recorded"; page.appendChild(rv);
    rootEl.appendChild(page);
    var view = PL.rv.create(rv, { scenarioId: scn.id, meta: null });
    view.update({ meta: null, scenarioId: scn.id, state: result.status, running: false, kpis: result.kpis || {}, samples: result.samples || [], result: result, log: result.log || [], live: false }, { force: true });
  }
  PL.renderReport = renderReport;
  window.renderReport = renderReport;
})();
