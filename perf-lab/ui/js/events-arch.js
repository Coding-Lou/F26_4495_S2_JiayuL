/* Architecture Explorer (21.1): an SVG diagram of both pipelines plus a component inspector.
 * The DIAGRAM is static design documentation (dashed outlines). LIVE INSTRUMENTATION is a separate, solid
 * badge that appears only when GET /api/events/live reported an observed state for that component.
 *   PL.ea.svg({ hlKeys, hlExp, selected, live, interactive })  -> markup string
 *   PL.ea.create(container, { exp, titleOf })                  -> interactive explorer (polls live state) */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u, esc = u.esc, h = u.h, E = PL.evc;

  var W = 1240, H = 660;
  var byId = {}; E.NODES.forEach(function (n) { byId[n.id] = n; });
  function box(n) { return { x: 20 + n.c * 154, y: E.ROW[n.r], w: 120, hgt: 80 }; }

  function liveOf(n) { return n.live && n.live.length && PL.evlive ? PL.evlive.lookup(n.live) : null; }
  function liveOk(l) { return !!(l && (l.state || l.text)); }
  function liveClass(l) { return liveOk(l) ? "ok" : "na"; }

  function nodeOn(n, o) {
    if (o.hlExp) return (n.exp || []).indexOf(o.hlExp) >= 0;
    if (o.hlKeys && o.hlKeys.length) return (n.hl || []).some(function (k) { return o.hlKeys.indexOf(k) >= 0; });
    return true;
  }
  function svg(o) {
    o = o || {};
    var filtered = !!(o.hlExp || (o.hlKeys && o.hlKeys.length));
    var out = ['<svg class="ea-svg" viewBox="0 0 ' + W + " " + H + '" role="group" aria-label="Architecture diagram of the two event-driven pipelines (static design, not measurements)">',
      '<defs><marker id="ea-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="currentColor"/></marker></defs>'];
    out.push('<rect class="ea-lane" x="8" y="14" width="' + (W - 16) + '" height="290" rx="10"/><text class="ea-lane-t" x="22" y="38">PIPELINE A: CDC cache invalidation. A raw change record of a table row, consumed only by the cache.</text>');
    out.push('<rect class="ea-lane" x="8" y="330" width="' + (W - 16) + '" height="322" rx="10"/><text class="ea-lane-t" x="22" y="354">PIPELINE B: domain events. A business fact chosen by the application; Debezium is only the transport.</text>');
    out.push('<text class="ea-note" x="' + (W - 22) + '" y="38" text-anchor="end">solid arrow: normal flow. dashed arrow: recovery or fallback path</text>');
    E.EDGES.forEach(function (e) {
      var on = !filtered || (nodeOn(byId[e.f], o) && nodeOn(byId[e.t], o));
      var d = e.p.map(function (p, i) { return (i ? "L" : "M") + p[0] + " " + p[1]; }).join("");
      out.push('<path d="' + d + '" class="ea-edge' + (e.dash ? " dash" : "") + (e.strong ? " strong" : "") + (on ? "" : " dim") + '" marker-end="url(#ea-arr)"><title>' + esc(byId[e.f].t + " to " + byId[e.t].t) + "</title></path>");
      if (e.l) { var a = e.p[Math.floor((e.p.length - 1) / 2)], b = e.p[Math.floor((e.p.length - 1) / 2) + 1]; out.push('<text class="ea-el' + (on ? "" : " dim") + '" x="' + ((a[0] + b[0]) / 2) + '" y="' + ((a[1] + b[1]) / 2 - 6) + '" text-anchor="middle">' + esc(e.l) + "</text>"); }
    });
    E.NODES.forEach(function (n) {
      var b = box(n), on = nodeOn(n, o), lv = o.live === false ? null : liveOf(n), sel = o.selected === n.id;
      var cls = "ea-node k-" + n.kind + (filtered ? (on ? " hl" : " dim") : "") + (sel ? " sel" : "");
      var attrs = o.interactive ? ' tabindex="0" role="button" aria-pressed="' + (sel ? "true" : "false") + '" aria-label="' + esc(n.t + ": " + n.s.join(" ") + ". Open the inspector.") + '"' : "";
      out.push('<g class="' + cls + '" data-id="' + n.id + '"' + attrs + '><rect class="ea-box" x="' + b.x + '" y="' + b.y + '" width="' + b.w + '" height="' + b.hgt + '" rx="8"/>');
      out.push('<text class="ea-t" x="' + (b.x + 60) + '" y="' + (b.y + 21) + '" text-anchor="middle">' + esc(n.t) + "</text>");
      n.s.forEach(function (line, i) { out.push('<text class="ea-s" x="' + (b.x + 60) + '" y="' + (b.y + 38 + i * 14) + '" text-anchor="middle">' + esc(line) + "</text>"); });
      if (o.interactive && n.live && n.live.length) {
        var cl = liveClass(lv), txt = cl === "ok" ? "LIVE: " + (function (t) { return t.length > 16 ? t.slice(0, 15) + "\u2026" : t; })(String(lv.state || lv.text)) : "live: unavailable";
        out.push('<g class="ea-live ' + cl + '"><rect x="' + (b.x + 8) + '" y="' + (b.y + 62) + '" width="104" height="14" rx="7"/><text x="' + (b.x + 60) + '" y="' + (b.y + 72.5) + '" text-anchor="middle">' + esc(txt) + "</text></g>");
      }
      out.push("</g>");
    });
    out.push("</svg>");
    return out.join("");
  }

  function legend() {
    return '<ul class="ea-legend" aria-label="Legend">' +
      '<li><svg width="34" height="18" aria-hidden="true"><rect class="lg-diagram" x="2" y="2" width="30" height="14" rx="4"/></svg><span><b>Diagram element</b>: dashed outline, static design explanation. It states how the system is built, not that it is running.</span></li>' +
      '<li><svg width="34" height="18" aria-hidden="true"><rect class="lg-live" x="2" y="2" width="30" height="14" rx="7"/></svg><span><b>LIVE instrumentation</b>: solid badge, a state the orchestrator actually observed a moment ago (with its source in the inspector).</span></li>' +
      '<li><svg width="34" height="18" aria-hidden="true"><rect class="lg-na" x="2" y="2" width="30" height="14" rx="7"/></svg><span><b>live: unavailable</b>: hollow badge, nothing was observed. It never means healthy.</span></li>' +
      '<li><svg width="34" height="18" aria-hidden="true"><line x1="2" y1="9" x2="32" y2="9" stroke="currentColor" stroke-width="2" stroke-dasharray="5 4"/></svg><span><b>Dashed arrow</b>: recovery or fallback path. Solid arrow: normal flow.</span></li></ul>';
  }

  function kv(rows) { return rows && rows.length ? '<table class="kv"><tbody>' + rows.map(function (r) { return "<tr><th scope=\"row\">" + esc(r[0]) + "</th><td>" + esc(r[1]) + "</td></tr>"; }).join("") + "</tbody></table>" : '<p class="muted small">No configuration of its own.</p>'; }
  function ul(items) { return items && items.length ? "<ul>" + items.map(function (i) { return "<li>" + esc(i) + "</li>"; }).join("") + "</ul>" : ""; }

  function liveBox(n) {
    var ls = PL.evlive && PL.evlive.state;
    if (!n.live || !n.live.length) return '<div class="ea-livebox na"><b>LIVE STATE</b> <span>not instrumented: GET /api/events/live does not report this element.</span></div>';
    var l = liveOf(n);
    if (liveOk(l)) return '<div class="ea-livebox ok"><b>LIVE STATE</b> <span class="ea-lv-state">' + esc(l.state || l.text) + "</span> <span class=\"small\">observed by " + esc(l.observedBy || "unspecified source") + (l.at ? " at " + esc(u.fmtShortTime(l.at)) : "") + (l.detail ? ". " + esc(l.detail) : "") + "</span></div>";
    var why = l && l.reason ? l.reason : (ls && ls.status === "ok" ? "the endpoint reported no value for this component" : (ls && ls.error) || "waiting for the first observation");
    return '<div class="ea-livebox na"><b>LIVE STATE</b> <span>live state unavailable</span> <span class="small">(' + esc(String(why)) + ")</span></div>";
  }
  function inspector(n) {
    return '<h3 id="ea-insp-h" tabindex="-1">' + esc(n.t + " " + n.s.join(" ")) + '</h3><p class="ea-tag">DIAGRAM: static design description. Kind: ' + esc(n.kind) + "</p>" + '<div class="ea-live-host">' + liveBox(n) + "</div>" +
      "<h4>Responsibility</h4><p>" + esc(n.what) + "</p><h4>Key configuration</h4>" + kv(n.config) +
      "<h4>Invariants it protects</h4>" + (ul(n.inv) || '<p class="muted small">None stated.</p>') + "<h4>Failure behaviour</h4><p>" + esc(n.fail) + "</p>" +
      '<h4>Source files</h4><ul class="files">' + (n.files || []).map(function (f) { return "<li><code>" + esc(f) + "</code></li>"; }).join("") + "</ul>" +
      "<h4>Experiments that exercise it</h4><p>" + ((n.exp || []).length ? n.exp.map(function (x) { return '<a class="chip" href="#/scenario/' + x + '">' + x + "</a> "; }).join("") : "none declared") + '</p><p class="muted small">Mapping taken from the verification lines of the design ADRs; the authoritative list for a run is its <code>events.architectureHighlight</code>.</p>';
  }

  function create(root, o) {
    o = o || {};
    var sel = null, exp = o.exp || "";
    var chips = h("div", { class: "chips", role: "group", "aria-label": "Highlight the components an experiment exercises" });
    var note = h("p", { class: "muted ea-note-p" });
    var host = h("div", { class: "diagram-wrap panel ea-wrap" });
    var insp = h("aside", { class: "panel ea-insp", "aria-label": "Component inspector" });
    var liveLine = h("p", { class: "ea-liveline", role: "status" });
    root.appendChild(h("div", { class: "ea-banner" }, h("b", null, "DIAGRAM versus LIVE INSTRUMENTATION. "), "The boxes and arrows explain the design and are the same whether or not anything is running. Numbers and states appear only as solid LIVE badges or in recorded run results."));
    root.appendChild(h("div", { class: "panel" }, h("div", { html: legend() }), liveLine));
    root.appendChild(chips); root.appendChild(note);
    var grid = h("div", { class: "ea-grid" }, host, insp); root.appendChild(grid);

    var exps = {}; E.NODES.forEach(function (n) { (n.exp || []).forEach(function (x) { exps[x] = 1; }); });
    var list = [""].concat(Object.keys(exps).sort());
    list.forEach(function (x) {
      var t = x ? x + (o.titleOf && o.titleOf(x) && o.titleOf(x) !== x ? " " + o.titleOf(x) : "") : "All components";
      chips.appendChild(h("button", { type: "button", class: "chip", "data-k": x, onclick: function () { exp = x; draw(); } }, t));
    });

    function draw() {
      host.innerHTML = svg({ interactive: true, hlExp: exp || null, selected: sel });
      Array.prototype.forEach.call(chips.children, function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-k") === exp)); });
      note.textContent = exp ? exp + ": highlighted components are the ones the design ADRs list for this experiment; the rest are dimmed." : "All components of both pipelines. Click a component, or focus it and press Enter, to inspect it.";
      Array.prototype.forEach.call(host.querySelectorAll(".ea-node"), function (g) {
        function pick() { sel = g.getAttribute("data-id"); draw(); var hh = document.getElementById("ea-insp-h"); if (hh) hh.focus(); }
        g.addEventListener("click", pick);
        g.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      });
      insp.innerHTML = sel ? inspector(byId[sel]) : '<h3>Component inspector</h3><p class="muted">Choose a component in the diagram. You get its responsibility, key configuration, source files, the invariants it protects, its failure behaviour, the experiments that exercise it and, when the orchestrator observes it, its LIVE STATE.</p>';
      lineUpdate();
    }
    function lineUpdate() {
      var ls = PL.evlive.state;
      liveLine.className = "ea-liveline " + (ls.status === "ok" ? "ok" : "na");
      liveLine.textContent = ls.status === "ok" ? "Live instrumentation: connected (GET /api/events/live, last read " + u.fmtShortTime(ls.at) + ")." : ls.status === "unknown" ? "Live instrumentation: reading GET /api/events/live..." : "Live instrumentation unavailable: " + (ls.error || "no observation") + ". The diagram below is still correct as design documentation; no component is shown as running.";
    }
    /* Live updates redraw only the badges, so focus and the open inspector stay put. */
    function onLive() {
      if (!root.isConnected) { PL.evlive.unsubscribe(onLive); return; }
      lineUpdate();
      var fresh = document.createElement("div"); fresh.innerHTML = svg({ interactive: true, hlExp: exp || null, selected: sel });
      Array.prototype.forEach.call(host.querySelectorAll(".ea-node"), function (g) {
        var f = fresh.querySelector('.ea-node[data-id="' + g.getAttribute("data-id") + '"] .ea-live'), c = g.querySelector(".ea-live");
        if (f && c) c.parentNode.replaceChild(f.cloneNode(true), c);
      });
      var hostEl = insp.querySelector(".ea-live-host"); if (hostEl && sel) hostEl.innerHTML = liveBox(byId[sel]);
    }
    draw();
    PL.evlive.start(onLive);
  }

  PL.ea = { svg: svg, legend: legend, create: create };
})();
