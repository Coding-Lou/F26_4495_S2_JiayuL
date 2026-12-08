/* Performance & Reliability Lab: application shell, routing and views.
 * Lifecycle badge and progress are driven ONLY by the orchestrator's SSE events. Nothing is simulated. */
(function () {
  "use strict";
  var PL = window.PL, u = PL.u, h = u.h, esc = u.esc, api = PL.api;
  var $ = function (id) { return document.getElementById(id); };

  var SERVICE_ORDER = [["edge", "Edge"], ["keycloak", "Keycloak"], ["activity", "Activity"], ["postgres", "PostgreSQL"], ["redis", "Redis"], ["prometheus", "Prometheus"], ["grafana", "Grafana"]];

  var S = {
    apiUp: null, health: null, scenarios: [], byId: {}, history: [], recorded: null,
    live: null, starting: false, params: {}, file: null, ctx: null, announce: ""
  };

  /* ---------- helpers ---------- */
  function announce(msg) { var el = $("sr-live"); if (el) { el.textContent = ""; setTimeout(function () { el.textContent = msg; }, 30); } }
  function scnId(x) { return x == null ? null : typeof x === "string" ? x : (x.id || x.scenarioId || null); }
  function isFixture() { return !!(S.health && S.health.fixture === true); }
  function globalState() {
    if (S.live && S.live.state) return S.live.state;
    if (S.live) return "CONNECTING";
    return (S.health && S.health.state) || "IDLE";
  }
  function isActive() {
    return S.starting || !!(S.live && S.live.running) || !!(S.health && u.ACTIVE[S.health.state]);
  }
  function metaOf(id) { return S.byId[id] || null; }
  function titleOf(id) {
    var m = metaOf(id); if (m && m.title) return m.title;
    var s = PL.content.SIDEBAR.concat(PL.content.SIDEBAR_CACHE).filter(function (x) { return x[0] === id; })[0]; return s ? s[1] : id;
  }
  function shortCommit(c) { return c ? String(c).slice(0, 8) : u.NA; }

  /* ---------- dialogs ---------- */
  function dialog(opts) {
    return new Promise(function (resolve) {
      var dlg = $("dlg");
      if (!dlg || !dlg.showModal) { resolve(window.confirm(opts.title + "\n\n" + (opts.text || ""))); return; }
      var body = $("dlg-body"); u.clear(body);
      body.appendChild(h("h2", { id: "dlg-title", text: opts.title }));
      if (opts.node) body.appendChild(opts.node);
      if (opts.text) body.appendChild(h("p", { text: opts.text }));
      var ok = $("dlg-ok"), cancel = $("dlg-cancel");
      ok.textContent = opts.confirm || "Confirm"; ok.className = "btn " + (opts.danger ? "btn-danger" : "btn-primary");
      cancel.hidden = !!opts.infoOnly; cancel.textContent = opts.cancel || "Cancel";
      function done(v) { dlg.removeEventListener("close", onClose); ok.onclick = null; cancel.onclick = null; if (dlg.open) dlg.close(); resolve(v); }
      function onClose() { done(false); }
      ok.onclick = function () { done(true); }; cancel.onclick = function () { done(false); };
      dlg.addEventListener("close", onClose);
      dlg.showModal(); (opts.danger ? cancel : ok).focus();
    });
  }

  /* ---------- header ---------- */
  function renderHeader() {
    var hl = S.health, pills = $("pills"); u.clear(pills);
    SERVICE_ORDER.forEach(function (p) {
      var st = (hl && hl.services && hl.services[p[0]]) || "UNKNOWN";
      var icon = st === "UP" ? "✓" : st === "DOWN" ? "✗" : "?";
      pills.appendChild(h("li", { class: "pill pill-" + st.toLowerCase(), title: p[1] + ": " + st }, h("span", { class: "pill-icon", "aria-hidden": "true", text: icon }), h("span", { class: "pill-name", text: p[1] }), h("span", { class: "pill-state", text: st })));
    });
    var env = hl && hl.env, parts = [];
    if (env) {
      if (env.composeProject) parts.push(env.composeProject);
      if (env.arch || env.os) parts.push([env.os, env.arch].filter(Boolean).join(" "));
      if (env.cpus) parts.push(env.cpus + " CPU");
      if (env.memoryGiB) parts.push(env.memoryGiB + " GiB");
      if (env.gitCommit) parts.push("commit " + shortCommit(env.gitCommit));
    }
    $("env").textContent = hl ? "Environment: " + (parts.join(" · ") || u.NA) : "Environment: unknown (orchestrator not reachable)";
    var st = globalState(), badge = $("state"); u.clear(badge); badge.appendChild(u.badge(st, { big: true }));
    badge.title = "Run state (from the orchestrator's event stream)";
    var g = $("grafana-link"), url = hl && (hl.grafanaUrl || (hl.grafana && hl.grafana.url));
    if (url && /^https?:\/\//.test(url)) { g.href = url; g.hidden = false; } else g.hidden = true;
    var fb = $("fixture-banner");
    fb.hidden = !isFixture() && !S.fixtureActive;
    if (S.fixtureActive && !isFixture()) fb.innerHTML = '<strong>ILLUSTRATIVE FIXTURE, NOT A RECORDED RUN.</strong> The event-driven result on this page is hand-written sample data loaded through the ?fixture= parameter. Nothing was measured.';
    else if (isFixture()) fb.innerHTML = '<strong>DEV FIXTURE: NOT MEASURED.</strong> This page is served by the UI development fixture server. Every number, chart and verdict is invented sample data. Nothing was run against Redis, PostgreSQL or the Group Events service.';
    document.body.classList.toggle("is-fixture", isFixture() || !!S.fixtureActive);
    var act = $("active-run");
    if (S.live && S.live.running && !(S.ctx && S.ctx.id === S.live.scenarioId)) {
      act.hidden = false; u.clear(act);
      act.appendChild(document.createTextNode("Run in progress: " + S.live.scenarioId + " (" + st + ") "));
      act.appendChild(h("a", { href: "#/scenario/" + encodeURIComponent(S.live.scenarioId) }, "open"));
    } else act.hidden = true;
  }

  function renderNav() {
    var nav = $("nav-list"); u.clear(nav);
    var cur = location.hash || "#/scenario/S01";
    function item(href, text, num) {
      var cur2 = cur === href || (href !== "#/" && cur.indexOf(href + "/") === 0);
      var a = h("a", { href: href, class: "nav-item" + (cur2 ? " active" : "") }, num ? h("span", { class: "nav-num", text: num }) : null, h("span", { text: text }));
      if (cur2) a.setAttribute("aria-current", "page");
      return h("li", null, a);
    }
    PL.content.SIDEBAR.forEach(function (s) { nav.appendChild(item("#/scenario/" + s[0], s[1], s[0])); });
    nav.appendChild(h("li", { class: "nav-sep", role: "separator" }));
    nav.appendChild(h("li", { class: "nav-group", role: "presentation", text: "Cache Performance and Consistency" }));
    PL.content.SIDEBAR_CACHE.forEach(function (s) { nav.appendChild(item("#/scenario/" + s[0], s[1], s[0])); });
    nav.appendChild(h("li", { class: "nav-sep", role: "separator" }));
    nav.appendChild(h("li", { class: "nav-group", role: "presentation", text: "Event-driven Architecture & CDC Reliability" }));
    nav.appendChild(item("#/events/architecture", "Architecture Explorer"));
    nav.appendChild(item("#/events/runner", "Experiment Runner"));
    nav.appendChild(item("#/events/compare", "Compare event runs"));
    PL.evc.EXPERIMENT_IDS.forEach(function (id) { nav.appendChild(item("#/scenario/" + id, (S.byId[id] && S.byId[id].title) || "Experiment " + id, id)); });
    nav.appendChild(h("li", { class: "nav-sep", role: "separator" }));
    nav.appendChild(item("#/history", "Test History"));
    nav.appendChild(item("#/architecture", "Architecture"));
  }

  /* ---------- data loading ---------- */
  function loadScenarios() {
    return api.scenarios().then(function (list) {
      S.scenarios = Array.isArray(list) ? list : (list && list.scenarios) || [];
      S.byId = {}; S.scenarios.forEach(function (s) { S.byId[s.id] = s; });
    });
  }
  function loadHistory() {
    return api.runs().then(function (l) { S.history = Array.isArray(l) ? l : (l && l.runs) || []; }, function () { S.history = S.history || []; })
      .then(function () { return api.recorded().then(function (r) { S.recorded = r ? (Array.isArray(r) ? r : r.runs || r.entries || []) : null; }, function () { /* optional */ }); });
  }

  var polling = false;
  function poll() {
    if (polling) return; polling = true;
    return api.health().then(function (hl) {
      var wasUp = S.apiUp; S.health = hl; S.apiUp = true;
      var p = S.scenarios.length ? Promise.resolve() : loadScenarios().then(loadHistory);
      return p.then(function () {
        renderHeader(); if (S.ctx) S.ctx.chrome();
        if (wasUp === false || wasUp === null) route();
        if (!(S.live && S.live.running) && !S.starting && hl && u.ACTIVE[hl.state]) return pickUpCurrent();
      });
    }, function () {
      var was = S.apiUp; S.apiUp = false; S.health = null; renderHeader();
      if (was !== false) route();
    }).then(function () { polling = false; }, function () { polling = false; });
  }
  function pickUpCurrent() {
    return api.current().then(function (c) {
      if (!c) return;
      var id = scnId(c.scenario) || c.scenarioId, runId = c.runId || c.id;
      if (!runId || !id || (S.live && S.live.runId === runId)) return;
      if (c.state && !u.ACTIVE[c.state]) return;
      attach(runId, id);
    }, function () { /* ignore */ });
  }

  /* ---------- live run (SSE) ---------- */
  function attach(runId, scenarioId) {
    if (S.live && S.live.sse) S.live.sse.close();
    var live = S.live = { runId: runId, scenarioId: scenarioId, state: null, running: true, progress: null, kpis: {}, samples: [], seen: {}, log: [], result: null, sseStatus: "connecting", startedAt: null, error: null };
    live.sse = PL.sse.connect(runId, {
      status: function (s) { live.sseStatus = s; if (S.ctx) S.ctx.chrome(); },
      stalled: function () { checkFinished(live); },
      event: function (name, d) { onEvent(live, name, d); }
    });
    renderHeader(); if (S.ctx && S.ctx.id === scenarioId) S.ctx.rebuildResults(); else if (S.ctx) S.ctx.chrome();
  }
  function onEvent(live, name, d) {
    if (S.live !== live) return;
    if (name === "state") {
      live.state = d.state; live.running = !!u.ACTIVE[d.state];
      if (!live.startedAt && d.at) live.startedAt = d.at;
      announce("Run " + live.scenarioId + ": " + d.state);
      renderHeader();
      if (!live.running && u.TERMINAL[d.state]) setTimeout(function () { checkFinished(live); }, 4000);
      if (S.ctx) S.ctx.chrome();
    } else if (name === "progress") {
      live.progress = d; if (S.ctx) S.ctx.chrome();
    } else if (name === "sample") {
      var s = d.sample || d;
      if (typeof s.seq === "number") { if (live.seen[s.seq]) return; live.seen[s.seq] = true; }
      live.samples.push(s);
      if (S.ctx) S.ctx.results();
    } else if (name === "kpi") {
      var k = d.kpis || d.kpi || d; Object.keys(k).forEach(function (x) { if (k[x] != null) live.kpis[x] = k[x]; });
      if (S.ctx) S.ctx.results();
    } else if (name === "log") {
      live.log.push(d); if (live.log.length > 500) live.log.shift(); if (S.ctx) S.ctx.results();
    } else if (name === "done") {
      var r = d.result || (d.runId || d.invariants ? d : null);
      var status = d.status || (r && r.status);
      live.running = false; if (status) live.state = status;
      if (r && r.invariants) finishWith(live, r);
      else api.run(live.runId).then(function (res) { finishWith(live, res); }, function (e) { live.error = "Result could not be loaded: " + e.message; if (S.ctx) S.ctx.chrome(); });
      announce("Run " + live.scenarioId + " finished: " + (status || ""));
      renderHeader();
    }
  }
  function finishWith(live, result) {
    if (S.live !== live) return;
    live.result = result; live.running = false; live.state = result.status || live.state;
    renderHeader(); if (S.ctx) { S.ctx.rebuildResults(); S.ctx.chrome(); }
    loadHistory();
  }
  function checkFinished(live) {
    if (S.live !== live || live.result) return;
    api.run(live.runId).then(function (res) { if (res && res.status && u.TERMINAL[res.status]) finishWith(live, res); }, function () { /* keep waiting */ });
  }

  function liveModel(id) {
    var l = S.live, meta = metaOf(id);
    if (!l || l.scenarioId !== id) return { meta: meta, scenarioId: id, state: "IDLE", running: false, kpis: {}, samples: [], result: null, log: [] };
    var res = l.result;
    return { meta: meta, scenarioId: id, state: l.state, running: l.running, kpis: PL.rv.mergeKpis(l.kpis, res), samples: res && res.samples && res.samples.length ? res.samples : l.samples, result: res, log: l.log };
  }

  /* ---------- Grafana ---------- */
  function grafanaHref(scn, from, to) {
    var hl = S.health, base = hl && (hl.grafanaUrl || (hl.grafana && hl.grafana.url));
    if (!base || !/^https?:\/\//.test(base)) return null;
    base = base.replace(/\/+$/, "");
    var key = PL.content.DASHBOARD_FOR[scn] || "business";
    var info = (hl.grafana && hl.grafana.dashboards && hl.grafana.dashboards[key]) || PL.content.DASHBOARD_FALLBACK[key];
    var uid = info && (info.uid || info), path = info && info.path ? "/" + info.path : "";
    var q = "?orgId=1" + (u.isNum(from) ? "&from=" + Math.floor(from) : "") + (u.isNum(to) ? "&to=" + Math.ceil(to) : "");
    return base + "/d/" + encodeURIComponent(uid) + path + q;
  }
  function runWindow(src) {
    if (!src) return [null, null];
    if (src.grafana && u.isNum(src.grafana.from)) return [src.grafana.from, src.grafana.to];
    var a = src.startedAt ? Date.parse(src.startedAt) : NaN, b = src.endedAt ? Date.parse(src.endedAt) : NaN;
    return [isNaN(a) ? null : a - 5000, isNaN(b) ? null : b + 15000];
  }

  function setRecordedStrip(result) {
    var el = $("recorded-strip"); if (!el) return;
    if (!result) { el.hidden = true; el.textContent = ""; return; }
    el.hidden = false; el.textContent = "";
    el.appendChild(document.createTextNode("\u23FA RECORDED TEST RUN \u2013 NOT LIVE"));
    el.appendChild(h("span", { text: "original " + u.fmtTime(result.startedAt) + " \u00B7 commit " + shortCommit(result.git && result.git.commit) + " \u00B7 " + PL.rv.envSummary(result) }));
  }

  /* ---------- routing ---------- */
  function route() {
    var main = $("main"), hash = location.hash || "#/scenario/S01";
    var parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
    S.ctx = null; renderNav(); renderHeader(); setRecordedStrip(null);
    u.clear(main);
    document.title = "Performance & Reliability Lab";
    S.fixtureActive = false;
    if (S.apiUp === false && parts[0] !== "file" && parts[0] !== "fixture") { main.appendChild(viewUnreachable()); main.focus(); return; }
    if (S.apiUp === null && parts[0] !== "file" && parts[0] !== "fixture") { main.appendChild(h("p", { class: "muted pad", text: "Connecting to the orchestrator…" })); return; }
    var v;
    switch (parts[0]) {
      case "scenario": v = viewScenario(parts[1] || "S01"); break;
      case "run": v = viewRun(parts[1], parts[2]); break;
      case "file": v = viewFile(); break;
      case "history": v = viewHistory(); break;
      case "compare": v = viewCompare(parts[1], parts[2]); break;
      case "architecture": v = viewArchitecture(parts[1]); break;
      case "fixture": v = viewFixture(); break;
      case "events":
        if (parts[1] === "runner") v = viewEventsRunner(parts[2]);
        else if (parts[1] === "compare") v = viewEventsCompare(parts[2], parts[3]);
        else v = viewEventsArchitecture(parts[2]);
        break;
      default: v = viewScenario("S01");
    }
    main.appendChild(v); main.scrollTop = 0; window.scrollTo(0, 0);
  }

  /* ---------- unreachable ---------- */
  function viewUnreachable() {
    var d = h("section", { class: "page unreachable", "aria-labelledby": "ur-h" });
    d.appendChild(h("h1", { id: "ur-h", text: "Orchestrator not reachable" }));
    d.appendChild(h("p", { text: "The lab UI could not reach its orchestrator API (" + (api.BASE || location.origin) + "). Nothing is shown as live while it is down. Start it from the repository root:" }));
    d.appendChild(h("pre", { class: "cmd", text: "node perf-lab/server/index.js\n# or\ncd perf-lab && npm start" }));
    d.appendChild(h("p", { class: "muted", text: "The orchestrator binds to 127.0.0.1:8099 and serves this UI. This page checks again every few seconds." }));
    var row = h("div", { class: "row" });
    row.appendChild(h("button", { class: "btn btn-primary", type: "button", onclick: function () { poll(); } }, "Check again"));
    row.appendChild(fileOpener());
    d.appendChild(row);
    d.appendChild(h("p", { class: "muted", text: "You can still open a saved result.json (or an exported report.html in the browser) without the orchestrator." }));
    return d;
  }

  function fileOpener() {
    var inp = h("input", { type: "file", accept: ".json,application/json", id: "file-in", class: "file-in" });
    inp.addEventListener("change", function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      var rd = new FileReader();
      rd.onload = function () {
        try {
          var r = JSON.parse(String(rd.result));
          if (!r || !r.scenario || !r.invariants) throw new Error("not a Performance Lab result.json (schema version 1)");
          S.file = r; location.hash = "#/file";
        } catch (e) { dialog({ title: "Cannot open this file", text: String(e.message || e), confirm: "OK", infoOnly: true }); }
      };
      rd.readAsText(f);
    });
    return h("label", { class: "btn btn-secondary file-btn" }, "Open a result.json file…", inp);
  }

  /* ---------- scenario view ---------- */
  function viewScenario(id) {
    var meta = metaOf(id), root = h("div", { class: "page" });
    document.title = id + " " + titleOf(id) + " | Performance & Reliability Lab";
    if (!meta && S.scenarios.length) {
      if (PL.evc.isEventsId(id)) {
        root.appendChild(h("p", { class: "eyebrow", text: id }));
        root.appendChild(h("h1", { text: "Experiment " + id }));
        root.appendChild(h("p", { class: "lead" }, u.badge("NOT RUN"), " Not exposed by the orchestrator yet: GET /api/scenarios has no descriptor for " + id + ", so it cannot be started and no result is shown."));
        root.appendChild(h("p", null, h("a", { href: "#/events/runner" }, "Back to the Experiment Runner")));
        return root;
      }
      root.appendChild(h("h1", { text: "Unknown scenario" }));
      root.appendChild(h("p", { text: "The orchestrator does not define scenario " + id + "." }));
      return root;
    }
    meta = meta || { id: id, title: titleOf(id), params: [], invariants: [], concepts: [] };
    var params = meta.params || [];
    if (!S.params[id]) { S.params[id] = {}; params.forEach(function (p) { S.params[id][p.name] = p.default; }); }
    var vals = S.params[id];

    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: id }), h("h1", { text: meta.title || titleOf(id) }), h("p", { class: "lead", text: meta.summary || "" })));

    /* setup: concepts + parameters */
    var setup = h("section", { class: "panel setup", "aria-labelledby": "h-setup" });
    setup.appendChild(h("h2", { id: "h-setup", text: "Experiment setup" }));
    var grid = h("div", { class: "setup-grid" });
    var left = h("div", null, h("h3", { text: "Technical concepts" }));
    var cl = h("ul", { class: "concepts" }); (meta.concepts || []).forEach(function (c) { cl.appendChild(h("li", { text: typeof c === "string" ? c : c.name || JSON.stringify(c) })); });
    left.appendChild(cl.children.length ? cl : h("p", { class: "muted", text: "No concepts supplied." }));
    var right = h("div", null, h("h3", { text: "Configurable parameters" }));
    var form = h("form", { class: "params", novalidate: "", onsubmit: function (e) { e.preventDefault(); } });
    var inputs = {};
    var presetSets = meta.presetSets || meta.presets;
    if (presetSets && presetSets.length) form.appendChild(presetRow("Scenario presets", presetSets, function (pr) { applyPreset(pr.params || pr.values || {}); }));
    params.forEach(function (p) { form.appendChild(paramField(p)); });
    if (!params.length) form.appendChild(h("p", { class: "muted", text: "This scenario has no configurable parameters." }));
    right.appendChild(form);
    grid.appendChild(left); grid.appendChild(right); setup.appendChild(grid);
    root.appendChild(setup);

    function presetRow(label, presets, apply) {
      var row = h("div", { class: "presets", role: "group", "aria-label": label });
      row.appendChild(h("span", { class: "presets-l", text: label + ":" }));
      presets.forEach(function (pr) {
        var text = typeof pr === "object" ? (pr.label || JSON.stringify(pr.params || pr.values || pr.value)) : String(pr);
        row.appendChild(h("button", { type: "button", class: "chip", onclick: function () { apply(typeof pr === "object" ? pr : { value: pr, params: null }); } }, text));
      });
      return row;
    }
    function applyPreset(map) {
      Object.keys(map).forEach(function (k) { if (inputs[k]) { setInput(k, map[k]); } });
      validate();
    }
    function setInput(name, v) {
      var el = inputs[name]; if (!el) return;
      if (el.type === "checkbox") el.checked = !!v; else el.value = v;
      vals[name] = readOne(name);
    }
    function paramField(p) {
      var wrap = h("div", { class: "field" }), idn = "p-" + id + "-" + p.name;
      var label = h("label", { for: idn, text: p.label || p.name });
      wrap.appendChild(label);
      var line = h("div", { class: "field-line" }), el;
      var opts = p.options || p.choices || p.values;
      if (p.type === "boolean" || p.type === "bool") {
        el = h("input", { type: "checkbox", id: idn }); el.checked = !!vals[p.name];
      } else if (opts && opts.length) {
        el = h("select", { id: idn });
        opts.forEach(function (o) { var v = typeof o === "object" ? o.value : o, t = typeof o === "object" ? (o.label || o.value) : o; var op = h("option", { value: v, text: t }); el.appendChild(op); });
        el.value = vals[p.name];
      } else {
        el = h("input", { type: "number", id: idn, inputmode: "decimal" });
        if (p.min != null) el.min = p.min; if (p.max != null) el.max = p.max; if (p.step != null) el.step = p.step;
        el.value = vals[p.name] == null ? "" : vals[p.name];
      }
      el.dataset.param = p.name; inputs[p.name] = el;
      el.addEventListener("input", function () { vals[p.name] = readOne(p.name); validate(); });
      el.addEventListener("change", function () { vals[p.name] = readOne(p.name); validate(); });
      line.appendChild(el);
      if (p.unit) line.appendChild(h("span", { class: "unit", text: p.unit }));
      wrap.appendChild(line);
      var hint = [];
      if (p.min != null && p.max != null) hint.push("allowed " + p.min + " to " + p.max + (p.unit ? " " + p.unit : ""));
      if (p.default != null) hint.push("default " + p.default);
      var hintEl = h("div", { class: "hint", id: idn + "-h", text: (p.description ? p.description + ". " : "") + hint.join(", ") });
      wrap.appendChild(hintEl); el.setAttribute("aria-describedby", idn + "-h");
      var err = h("div", { class: "field-err", id: idn + "-e", role: "alert" }); wrap.appendChild(err);
      if (p.presets && p.presets.length && !(opts && opts.length)) wrap.appendChild(presetRow("Presets", p.presets, function (pr) {
        if (pr.params || pr.values) applyPreset(pr.params || pr.values); else setInput(p.name, pr.value != null ? pr.value : pr); validate();
      }));
      return wrap;
    }
    function readOne(name) {
      var el = inputs[name], p = params.filter(function (x) { return x.name === name; })[0] || {};
      if (el.type === "checkbox") return el.checked;
      if (el.tagName === "SELECT") { var f = (p.options || p.choices || p.values || []).filter(function (o) { return String(typeof o === "object" ? o.value : o) === el.value; })[0]; return typeof f === "object" ? f.value : (f != null ? f : el.value); }
      return el.value === "" ? null : Number(el.value);
    }
    var valid = true;
    function validate() {
      valid = true;
      params.forEach(function (p) {
        var el = inputs[p.name], err = el.closest(".field").querySelector(".field-err"), msg = "", v = readOne(p.name);
        if (el.type === "number") {
          if (v == null || !isFinite(v)) msg = "Enter a number.";
          else if (p.min != null && v < p.min) msg = "Minimum is " + p.min + ".";
          else if (p.max != null && v > p.max) msg = "Maximum is " + p.max + ".";
          else if ((p.type === "int" || p.type === "integer") && !Number.isInteger(v)) msg = "Enter a whole number.";
        }
        err.textContent = msg; el.setAttribute("aria-invalid", msg ? "true" : "false"); if (msg) valid = false;
      });
      ctx.chrome();
    }

    /* controls */
    var controls = h("section", { class: "panel controls", "aria-labelledby": "h-ctl" });
    controls.appendChild(h("h2", { id: "h-ctl", text: "Run controls" }));
    var bar = h("div", { class: "btn-row" });
    var bRun = h("button", { class: "btn btn-primary btn-lg", type: "button", onclick: onRun }, "▶ Run Experiment");
    var bStop = h("button", { class: "btn btn-danger btn-lg", type: "button", onclick: onStop }, "■ Stop Experiment");
    var bReset = h("button", { class: "btn btn-secondary", type: "button", onclick: function () { params.forEach(function (p) { setInput(p.name, p.default); }); validate(); announce("Configuration reset to defaults"); } }, "Reset Configuration");
    var aGraf = h("a", { class: "btn btn-secondary", target: "_blank", rel: "noopener" }, "View in Grafana ↗");
    bar.appendChild(bRun); bar.appendChild(bStop); bar.appendChild(bReset); bar.appendChild(aGraf);
    controls.appendChild(bar);
    var bar2 = h("div", { class: "btn-row" });
    var expWrap = h("div", { class: "export", role: "group", "aria-label": "Export result" }, h("span", { class: "export-l", text: "Export Result:" }));
    var expLinks = ["json", "csv", "html"].map(function (f) { var a = h("a", { class: "btn btn-secondary", download: "" }, f.toUpperCase()); expWrap.appendChild(a); return [f, a]; });
    bar2.appendChild(expWrap);
    var sel = h("select", { id: "replay-sel", "aria-label": "Recorded run to replay" });
    var bReplay = h("button", { class: "btn btn-secondary", type: "button", onclick: function () {
      if (!sel.value) return; var p = sel.value.split(":"); location.hash = "#/run/" + encodeURIComponent(p.slice(1).join(":")) + (p[0] === "r" ? "/recorded" : "");
    } }, "Replay Recorded Run");
    bar2.appendChild(h("div", { class: "replay-pick" }, sel, bReplay)); bar2.appendChild(fileOpener());
    controls.appendChild(bar2);
    var notice = h("div", { class: "notice", role: "status", "aria-live": "polite", hidden: "" }); controls.appendChild(notice);
    var stopHelp = h("p", { class: "muted small", text: "Stop Experiment stops generating traffic, restores any fault and verifies what happened. It does not cancel registrations that were already admitted." });
    controls.appendChild(stopHelp);
    root.appendChild(controls);

    /* status + progress */
    var status = h("section", { class: "panel status", "aria-labelledby": "h-st" });
    status.appendChild(h("h2", { id: "h-st", class: "sr-only" }, "Run status"));
    var stBadge = h("div", { class: "st-badge" }), stSteps = h("ol", { class: "steps-l", "aria-label": "Lifecycle" }), stProg = h("div", { class: "st-prog" }), stMeta = h("div", { class: "st-meta muted" });
    status.appendChild(h("div", { class: "st-top" }, stBadge, stMeta)); status.appendChild(stSteps); status.appendChild(stProg);
    root.appendChild(status);

    var resRoot = h("div", { class: "results" }); root.appendChild(resRoot);
    var rvv = null;

    function buildResults() {
      u.clear(resRoot); rvv = PL.rv.create(resRoot, { scenarioId: id, meta: meta });
      rvv.update(liveModel(id), { force: true });
    }

    var ctx = S.ctx = {
      id: id,
      chrome: function () { renderChrome(); },
      results: u.throttle(function () { if (rvv && S.ctx === ctx) rvv.updateLive(liveModel(id)); }, 700),
      rebuildResults: function () { if (S.ctx === ctx) { rvv.update(liveModel(id), { force: true }); } }
    };

    function renderChrome() {
      var l = S.live, mine = l && l.scenarioId === id, active = isActive(), st = mine ? (l.state || "CONNECTING") : "IDLE";
      var other = active && !!l && !mine;
      bRun.disabled = active || !valid || !S.apiUp;
      bRun.title = active ? "A run is already active; only one run can execute at a time." : "";
      bStop.disabled = !(l && l.running && l.runId);
      bStop.title = bStop.disabled ? "Only available while a run is active" : "";
      /* Grafana */
      var w = mine ? runWindow(l.result || { startedAt: l.startedAt, endedAt: l.running ? new Date().toISOString() : null }) : [null, null];
      var href = grafanaHref(id, w[0], mine && l.running ? null : w[1]);
      if (href) { aGraf.href = href; aGraf.removeAttribute("aria-disabled"); aGraf.classList.remove("disabled"); } else { aGraf.removeAttribute("href"); aGraf.setAttribute("aria-disabled", "true"); aGraf.classList.add("disabled"); }
      aGraf.title = href ? (w[0] ? "Opens the dashboard with this run's time range" : "Opens the dashboard (no run selected: default time range)") : "Grafana URL not available";
      /* export */
      var done = mine && l.result && l.runId;
      expLinks.forEach(function (p) {
        if (done) { p[1].href = api.exportUrl(l.runId, p[0]); p[1].removeAttribute("aria-disabled"); p[1].classList.remove("disabled"); p[1].download = "perf-lab-" + l.runId + "." + p[0]; }
        else { p[1].removeAttribute("href"); p[1].setAttribute("aria-disabled", "true"); p[1].classList.add("disabled"); }
      });
      /* replay select */
      fillReplay();
      /* status */
      u.clear(stBadge); stBadge.appendChild(u.badge(st, { big: true }));
      u.clear(stMeta);
      if (other) stMeta.appendChild(h("span", null, "Another run is active: " + l.scenarioId + ". ", h("a", { href: "#/scenario/" + encodeURIComponent(l.scenarioId) }, "Open it")));
      else if (mine) {
        stMeta.appendChild(document.createTextNode("Run " + l.runId + (l.startedAt ? " · started " + u.fmtShortTime(l.startedAt) : "") + " · event stream: " + l.sseStatus));
        if (l.error) stMeta.appendChild(h("div", { class: "err", text: l.error }));
      } else stMeta.appendChild(document.createTextNode("No run in progress. Choose parameters and press Run Experiment."));
      renderSteps(st, mine);
      renderProgress(mine ? l : null);
    }
    var LIFE = ["PREPARING TEST DATA", "WARMING UP", "RUNNING", "VERIFYING"];
    function renderSteps(st, mine) {
      u.clear(stSteps);
      var idx = LIFE.indexOf(st), terminal = !!u.TERMINAL[st];
      LIFE.forEach(function (n, i) {
        var cls = "step" + (n === st ? " current" : (terminal && mine) || (idx > i) ? " done" : "");
        stSteps.appendChild(h("li", { class: cls }, h("span", { class: "step-dot", "aria-hidden": "true", text: n === st ? "●" : (cls.indexOf("done") >= 0 ? "✓" : "○") }), n));
      });
      stSteps.appendChild(h("li", { class: "step" + (terminal ? " current" : "") }, h("span", { class: "step-dot", "aria-hidden": "true", text: terminal ? "●" : "○" }), terminal ? st : "PASS / FAIL / INCONCLUSIVE / STOPPED"));
    }
    function renderProgress(l) {
      u.clear(stProg);
      var p = l && l.progress;
      if (l && !l.running && u.TERMINAL[l.state]) { stProg.appendChild(h("div", { class: "prog-msg", text: "Run finished: " + l.state + ". No further progress." })); return; }
      if (!p) { stProg.appendChild(h("div", { class: "muted", text: l && l.running ? "Waiting for the first progress event from the orchestrator…" : "" })); return; }
      var line = (p.phase ? p.phase + ": " : "") + (p.message || "");
      stProg.appendChild(h("div", { class: "prog-msg", text: line }));
      if (u.isNum(p.total) && p.total > 0 && u.isNum(p.done)) {
        var pct = Math.max(0, Math.min(100, p.done / p.total * 100));
        var bar = h("div", { class: "bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(p.total), "aria-valuenow": String(p.done), "aria-label": "Progress of the current phase" }, h("div", { class: "bar-fill", style: "width:" + pct + "%" }));
        stProg.appendChild(bar); stProg.appendChild(h("div", { class: "prog-num", text: u.fmtInt(p.done) + " of " + u.fmtInt(p.total) + " (" + pct.toFixed(0) + "%)" }));
      } else stProg.appendChild(h("div", { class: "muted small", text: "No completion total reported for this phase." }));
    }
    function fillReplay() {
      var key = JSON.stringify([S.history.length, S.recorded && S.recorded.length, id]);
      if (sel._key === key) return; sel._key = key; u.clear(sel);
      var n = 0;
      sel.appendChild(h("option", { value: "", text: "Select a recorded run…" }));
      (S.recorded || []).forEach(function (r) { if ((scnId(r.scenario) || r.scenarioId) === id) { n++; sel.appendChild(h("option", { value: "r:" + (r.runId || r.id), text: "Curated · " + u.fmtTime(r.startedAt) + " · " + (r.status || "") + " · " + shortCommit(r.gitCommit || (r.git && r.git.commit)) })); } });
      S.history.forEach(function (r) { if (scnId(r.scenario) === id) { n++; sel.appendChild(h("option", { value: "h:" + r.runId, text: "History · " + u.fmtTime(r.startedAt) + " · " + (r.status || "") + " · " + shortCommit(r.gitCommit) })); } });
      if (!n) { sel.firstChild.textContent = "No recorded runs for this scenario yet"; }
      bReplay.disabled = !n;
    }
    function showNotice(msg, kind) { notice.hidden = !msg; notice.className = "notice " + (kind || "info"); notice.textContent = msg || ""; }

    function largeWarnings(p) {
      var w = meta.warnLargeAt, out = [];
      if (w == null) return out;
      if (typeof w === "number") params.forEach(function (x) { if (/users|vus|virtual/i.test(x.name) && u.isNum(p[x.name]) && p[x.name] > w) out.push((x.label || x.name) + ": " + p[x.name] + " (above " + w + ")"); });
      else if (typeof w === "object") Object.keys(w).forEach(function (k) { if (u.isNum(p[k]) && p[k] > w[k]) out.push(k + ": " + p[k] + " (above " + w[k] + ")"); });
      return out;
    }
    function onRun() {
      validate(); if (!valid) { var bad = form.querySelector("[aria-invalid=true]"); if (bad) bad.focus(); return; }
      var p = {}; params.forEach(function (x) { p[x.name] = vals[x.name]; });
      var warn = largeWarnings(p), pre = warn.length ? dialog({
        title: "Start a large workload?", confirm: "Start anyway", danger: true,
        node: h("div", null, h("p", { text: "This workload is larger than the recommended size and can saturate this machine. Results then describe an overloaded laptop, not the architecture." }), h("ul", null, warn.map(function (w) { return h("li", { text: w }); })), h("p", { class: "muted", text: "The orchestrator enforces hard limits (max 1000 users, max 300 s) regardless of this page." }))
      }) : Promise.resolve(true);
      pre.then(function (ok) {
        if (!ok) return;
        S.starting = true; showNotice(""); ctx.chrome();
        api.start(id, p).then(function (r) {
          S.starting = false; attach(r.runId || r.id, id); announce("Run " + id + " started");
        }, function (e) {
          S.starting = false;
          if (e.status === 409) { showNotice("Another run is already active, so this one was not started. Attaching to the active run.", "warn"); pickUpCurrent().then(function () { poll(); }); }
          else if (e.status === 400) showNotice("The orchestrator rejected the parameters: " + e.message, "err");
          else showNotice("Could not start the run: " + e.message, "err");
          ctx.chrome();
        });
      });
    }
    function onStop() {
      var l = S.live; if (!l || !l.running) return;
      dialog({
        title: "Stop this experiment?", confirm: "Stop experiment", danger: true,
        node: h("div", null, h("p", { text: "The lab stops generating traffic, restores any injected fault, and then verifies whatever happened. The final status will be STOPPED." }),
          h("p", { class: "dlg-strong", text: "Registrations that were already admitted are NOT cancelled. They continue to be fulfilled, and the verification reports their real state." }))
      }).then(function (ok) {
        if (!ok) return;
        api.stop(l.runId).then(function () { showNotice("Stop requested. Waiting for the orchestrator to restore faults and verify.", "info"); }, function (e) { showNotice("Stop failed: " + e.message, "err"); });
      });
    }

    buildResults(); validate(); renderChrome();
    return root;
  }

  /* ---------- replay (recorded run) ---------- */
  function viewRun(runId, src) {
    var root = h("div", { class: "page" });
    root.appendChild(h("p", { class: "muted pad", text: "Loading recorded run…" }));
    var token = { id: null, chrome: function () {}, results: function () {}, rebuildResults: function () {} }; S.ctx = token;
    var p = src === "recorded" ? api.recordedRun(runId).catch(function () { return api.run(runId); }) : api.run(runId).catch(function (e) { if (e.status === 404) return api.recordedRun(runId); throw e; });
    p.then(function (res) {
      if (S.ctx !== token) return;
      u.clear(root);
      if (res && res.inProgress) { root.appendChild(errPanel("Run " + runId + " is still in progress", "It has no stored result yet. Open its scenario page to follow it live.")); return; }
      root.appendChild(replayPage(res, { runId: runId, api: src !== "recorded" }));
    }, function (e) { u.clear(root); root.appendChild(errPanel("Could not load run " + runId, e.message)); });
    return root;
  }
  function viewFile() {
    if (!S.file) { return errPanel("No file loaded", "Open a result.json file first."); }
    return replayPage(S.file, { runId: S.file.runId, api: false });
  }
  function errPanel(title, msg) {
    var d = h("section", { class: "page" }, h("h1", { text: title }), h("p", { class: "err", text: msg }), h("p", null, h("a", { href: "#/history" }, "Back to Test History")));
    return d;
  }
  var envSummary = PL.rv.envSummary, configSummary = PL.rv.configSummary;
  function replayPage(result, o) {
    var id = scnId(result.scenario), meta = metaOf(id) || { id: id, title: result.scenario && result.scenario.title, params: [], invariants: [] };
    var root = h("div", { class: "page" });
    document.title = "Recorded: " + id + " " + (result.runId || "") + " | Performance & Reliability Lab";
    root.appendChild(PL.rv.recordedBanner(result));
    setRecordedStrip(result);

    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: id + " · replay" }), h("h1", { text: (meta.title || (result.scenario && result.scenario.title) || id) }),
      h("p", { class: "lead" }, u.badge(result.status, { big: true }), " ", "recorded " + u.fmtTime(result.startedAt) + ", duration " + u.fmtDuration(result.durationMs))));
    var bar = h("div", { class: "btn-row panel" });
    bar.appendChild(h("a", { class: "btn btn-secondary", href: "#/scenario/" + encodeURIComponent(id) }, "← Back to the live view"));
    bar.appendChild(h("button", { class: "btn btn-secondary", type: "button", onclick: function () {
      var cfg = result.config || {}; S.params[id] = S.params[id] || {}; (meta.params || []).forEach(function (p) { if (cfg[p.name] != null) S.params[id][p.name] = cfg[p.name]; });
      location.hash = "#/scenario/" + encodeURIComponent(id);
    } }, "Use this configuration"));
    var w = runWindow(result), gh = grafanaHref(id, w[0], w[1]);
    var ga = h("a", { class: "btn btn-secondary" + (gh ? "" : " disabled"), target: "_blank", rel: "noopener" }, "View in Grafana ↗");
    if (gh) ga.href = gh; else ga.setAttribute("aria-disabled", "true"); ga.title = gh ? "Grafana only has this data while its Prometheus retention still covers the original time range" : "Grafana URL not available";
    bar.appendChild(ga);
    if (o.api && S.apiUp) {
      var ex = h("span", { class: "export", role: "group", "aria-label": "Export result" }, h("span", { class: "export-l", text: "Export:" }));
      ["json", "csv", "html"].forEach(function (f) { ex.appendChild(h("a", { class: "btn btn-secondary", href: api.exportUrl(result.runId, f), download: "" }, f.toUpperCase())); });
      bar.appendChild(ex);
    }
    bar.appendChild(h("button", { class: "btn btn-secondary", type: "button", onclick: function () { u.download("perf-lab-" + result.runId + ".json", JSON.stringify(result, null, 2), "application/json"); } }, "Save JSON"));
    root.appendChild(bar);
    var rr = h("div", { class: "results recorded" }); root.appendChild(rr);
    var view = PL.rv.create(rr, { scenarioId: id, meta: meta });
    S.ctx = null;
    view.update({ meta: meta, scenarioId: id, state: result.status, running: false, kpis: result.kpis || {}, samples: result.samples || [], result: result, log: result.log || [], live: false }, { force: true });
    return root;
  }

  /* ---------- history ---------- */
  function viewHistory() {
    var root = h("div", { class: "page" }), box = h("div");
    S.ctx = null;
    root.appendChild(h("header", { class: "page-head" }, h("h1", { text: "Test History" }), h("p", { class: "lead", text: "Runs recorded by the orchestrator in perf-lab/results, newest first. Open one to replay it, or select two runs of the same scenario to compare them." })));
    root.appendChild(box);
    var filter = "";
    var checked = {};
    function draw() {
      u.clear(box);
      var rows = S.history.filter(function (r) { return !filter || scnId(r.scenario) === filter; });
      var f = h("div", { class: "panel btn-row" });
      var sel = h("select", { "aria-label": "Filter by scenario", onchange: function () { filter = sel.value; draw(); } }, h("option", { value: "", text: "All scenarios" }));
      PL.content.SIDEBAR.concat(PL.content.SIDEBAR_CACHE).forEach(function (s) { sel.appendChild(h("option", { value: s[0], text: s[0] + " " + s[1] })); }); PL.evc.EXPERIMENT_IDS.forEach(function (id) { sel.appendChild(h("option", { value: id, text: id + " " + eventTitle(id) })); }); sel.value = filter;
      var cmp = h("button", { class: "btn btn-primary", type: "button", disabled: "", onclick: function () { var k = Object.keys(checked).filter(function (x) { return checked[x]; }); location.hash = "#/compare/" + encodeURIComponent(k[0]) + "/" + encodeURIComponent(k[1]); } }, "Compare selected (2)");
      var reload = h("button", { class: "btn btn-secondary", type: "button", onclick: function () { loadHistory().then(draw); } }, "Refresh");
      f.appendChild(h("label", null, "Scenario ", sel)); f.appendChild(cmp); f.appendChild(reload); f.appendChild(fileOpener()); box.appendChild(f);
      function updCmp() {
        var k = Object.keys(checked).filter(function (x) { return checked[x]; });
        var same = k.length === 2 && scnId(S.history.filter(function (r) { return r.runId === k[0]; })[0].scenario) === scnId(S.history.filter(function (r) { return r.runId === k[1]; })[0].scenario);
        cmp.disabled = !same; cmp.title = k.length === 2 && !same ? "Only runs of the same scenario can be compared" : "";
      }
      if (!rows.length) box.appendChild(h("p", { class: "chart-empty", text: S.history.length ? "No runs for this scenario." : "No runs recorded yet. Run an experiment to create one." }));
      else {
        var t = h("table", { class: "data hist" }, h("thead", null, h("tr", null, ["Compare", "Time", "Scenario", "Status", "Commit", "Summary", ""].map(function (c) { return h("th", { scope: "col", text: c }); }))));
        var tb = h("tbody");
        rows.forEach(function (r) {
          var cb = h("input", { type: "checkbox", "aria-label": "Select run " + r.runId + " for comparison" }); cb.checked = !!checked[r.runId];
          cb.addEventListener("change", function () { checked[r.runId] = cb.checked; var k = Object.keys(checked).filter(function (x) { return checked[x]; }); if (k.length > 2) { checked[k[0]] = false; draw(); return; } updCmp(); });
          tb.appendChild(h("tr", null, h("td", null, cb), h("td", { class: "mono", text: u.fmtTime(r.startedAt) }), h("td", { text: scnId(r.scenario) + " " + titleOf(scnId(r.scenario)) }), h("td", null, u.badge(r.status)), h("td", { class: "mono", text: shortCommit(r.gitCommit) }),
            h("td", { text: typeof r.summary === "string" ? r.summary : u.fmtAny(r.summary) }), h("td", null, h("a", { class: "btn btn-secondary", href: "#/run/" + encodeURIComponent(r.runId) }, "Open"))));
        });
        t.appendChild(tb); box.appendChild(h("div", { class: "table-scroll" }, t)); updCmp();
      }
      if (S.recorded && S.recorded.length) {
        box.appendChild(h("h2", { text: "Curated recorded runs" }));
        box.appendChild(h("p", { class: "muted", text: "Promoted into perf-lab/recorded for offline demonstration." }));
        var t2 = h("table", { class: "data" }, h("thead", null, h("tr", null, ["Time", "Scenario", "Status", "Commit", ""].map(function (c) { return h("th", { scope: "col", text: c }); }))));
        var tb2 = h("tbody");
        S.recorded.forEach(function (r) { var rid = r.runId || r.id; tb2.appendChild(h("tr", null, h("td", { class: "mono", text: u.fmtTime(r.startedAt) }), h("td", { text: (scnId(r.scenario) || r.scenarioId || "") }), h("td", null, u.badge(r.status || "")), h("td", { class: "mono", text: shortCommit(r.gitCommit || (r.git && r.git.commit)) }), h("td", null, h("a", { class: "btn btn-secondary", href: "#/run/" + encodeURIComponent(rid) + "/recorded" }, "Open")))); });
        t2.appendChild(tb2); box.appendChild(h("div", { class: "table-scroll" }, t2));
      } else if (S.recorded === null) box.appendChild(h("p", { class: "muted small", text: "The orchestrator offers no curated recorded-run index (GET /api/recorded); only the history above is available." }));
    }
    loadHistory().then(draw, draw); draw();
    return root;
  }

  function viewCompare(a, b) {
    var root = h("div", { class: "page" });
    S.ctx = null;
    root.appendChild(h("header", { class: "page-head" }, h("h1", { text: "Compare runs" }), h("p", { class: "lead" }, h("a", { href: "#/history" }, "← Test History"))));
    var box = h("div", null, h("p", { class: "muted", text: "Loading both runs…" })); root.appendChild(box);
    Promise.all([api.run(a), api.run(b), api.compare(a, b).catch(function () { return null; })]).then(function (r) {
      var ra = r[0], rb = r[1]; u.clear(box);
      if (scnId(ra.scenario) !== scnId(rb.scenario)) { box.appendChild(h("p", { class: "err", text: "These runs belong to different scenarios and cannot be compared." })); return; }
      var hd = h("div", { class: "cmp-head" });
      [["A", ra], ["B", rb]].forEach(function (x) {
        hd.appendChild(h("div", { class: "panel" }, h("h2", { text: "Run " + x[0] }), u.badge(x[1].status), h("dl", { class: "br-facts" },
          h("dt", { text: "Run" }), h("dd", { text: x[1].runId }), h("dt", { text: "Started" }), h("dd", { text: u.fmtTime(x[1].startedAt) }), h("dt", { text: "Commit" }), h("dd", { text: shortCommit(x[1].git && x[1].git.commit) }),
          h("dt", { text: "Configuration" }), h("dd", { text: configSummary(x[1]) }), h("dt", { text: "Environment" }), h("dd", { text: envSummary(x[1]) })), h("a", { href: "#/run/" + encodeURIComponent(x[1].runId) }, "Open this run")));
      });
      box.appendChild(hd);
      var rows = PL.rv.KPIS.map(function (k) {
        var va = (ra.kpis || {})[k[0]], vb = (rb.kpis || {})[k[0]], d = u.isNum(va) && u.isNum(vb) ? vb - va : null;
        var fmt = function (v) { return k[2] === "ms" ? u.fmtMs(v) : k[2] === "num1" ? u.fmtNum(v, 1) : u.fmtInt(v); };
        return h("tr", null, h("th", { scope: "row", text: k[1] }), h("td", { text: fmt(va) }), h("td", { text: fmt(vb) }), h("td", { class: "mono", text: d == null ? u.NA : (d > 0 ? "+" : "") + (k[2] === "ms" ? u.fmtNum(d, 1) + " ms" : u.fmtNum(d, k[2] === "num1" ? 1 : 0)) }));
      });
      box.appendChild(h("h2", { text: "Key metrics" })); box.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "data" }, h("thead", null, h("tr", null, ["Metric", "Run A", "Run B", "B minus A"].map(function (c) { return h("th", { scope: "col", text: c }); }))), h("tbody", null, rows))));
      var ids = {}; (ra.invariants || []).concat(rb.invariants || []).forEach(function (i) { ids[i.id || i.name] = i.name || i.id; });
      function find(r, k) { return (r.invariants || []).filter(function (i) { return (i.id || i.name) === k; })[0]; }
      var irows = Object.keys(ids).map(function (k) {
        var ia = find(ra, k), ib = find(rb, k);
        return h("tr", null, h("th", { scope: "row", text: ids[k] }), h("td", null, ia ? u.badge(ia.result) : u.NA, ia ? h("div", { class: "small muted", text: u.fmtAny(ia.observed) }) : null), h("td", null, ib ? u.badge(ib.result) : u.NA, ib ? h("div", { class: "small muted", text: u.fmtAny(ib.observed) }) : null),
          h("td", { text: ia && ib ? (ia.result === ib.result ? "same" : "changed") : u.NA }));
      });
      box.appendChild(h("h2", { text: "Business invariants" })); box.appendChild(h("div", { class: "table-scroll" }, h("table", { class: "data" }, h("thead", null, h("tr", null, ["Invariant", "Run A", "Run B", "Verdict"].map(function (c) { return h("th", { scope: "col", text: c }); }))), h("tbody", null, irows))));
      var cfgKeys = {}; Object.keys(ra.config || {}).concat(Object.keys(rb.config || {})).forEach(function (k) { cfgKeys[k] = 1; });
      var diffs = Object.keys(cfgKeys).filter(function (k) { return JSON.stringify((ra.config || {})[k]) !== JSON.stringify((rb.config || {})[k]); });
      box.appendChild(h("h2", { text: "Configuration differences" }));
      box.appendChild(diffs.length ? h("ul", null, diffs.map(function (k) { return h("li", { text: k + ": " + u.fmtAny((ra.config || {})[k]) + " → " + u.fmtAny((rb.config || {})[k]) }); })) : h("p", { class: "muted", text: "Identical configuration." }));
      box.appendChild(h("p", { class: "muted small", text: "Differences between runs on a laptop include background load and thermal state; compare configuration and environment before drawing conclusions." }));
    }, function (e) { u.clear(box); box.appendChild(h("p", { class: "err", text: "Could not load the runs: " + e.message })); });
    return root;
  }

  /* ---------- architecture ---------- */
  function viewArchitecture(sel) {
    S.ctx = null;
    var root = h("div", { class: "page" });
    root.appendChild(h("header", { class: "page-head" }, h("h1", { text: "Architecture" }), h("p", { class: "lead", text: "How a Group Event registration flows through the system. Choose a scenario to highlight the components it exercises." })));
    var tabs = h("div", { class: "chips", role: "group", "aria-label": "Highlight a scenario" });
    var host = h("div", { class: "diagram-wrap panel" }), note = h("p", { class: "muted" });
    function draw(k) {
      host.innerHTML = PL.content.diagram(k); note.textContent = k ? k + ": " + PL.content.diagramNote(k) : PL.content.diagramNote(null);
      Array.prototype.forEach.call(tabs.children, function (b) { b.setAttribute("aria-pressed", String(b.dataset.k === (k || ""))); });
    }
    [["", "All components"]].concat(PL.content.SIDEBAR).forEach(function (s) { var b = h("button", { type: "button", class: "chip", dataset: { k: s[0] }, onclick: function () { draw(s[0]); } }, s[0] ? s[0] + " " + s[1] : s[1]); tabs.appendChild(b); });
    root.appendChild(tabs); root.appendChild(note); root.appendChild(host);
    draw(sel && PL.content.get(sel) ? sel : "");
    var sec = h("section", { class: "panel" });
    sec.innerHTML = "<h2>Two stages, one source of truth</h2>" +
      "<ol class=\"steps\"><li><b>Admission (synchronous, Redis).</b> The API validates the JWT and calls one atomic Lua script: duplicate check, event status and window, seat counter, admitted set and stream entry. The answer is 202 QUEUED, 200 (idempotent repeat) or a 409 business code. Rejections change no state.</li>" +
      "<li><b>Fulfilment (asynchronous, PostgreSQL).</b> The stream consumer reads each entry, inserts the registration and runs a guarded UPDATE (seats_taken &lt; capacity) in one transaction, then acknowledges. A partial unique index forbids two active registrations per participant and a CHECK constraint forbids seats_taken &gt; capacity.</li>" +
      "<li><b>Failure and recovery.</b> Unacknowledged entries stay in the pending list and are reclaimed after an idle time; permanent failures write a FAILED record and release the Redis seat atomically with the acknowledgement; exhausted entries go to a dead-letter stream.</li>" +
      "<li><b>Observation.</b> The lab reads Redis and PostgreSQL read-only, scrapes Prometheus metrics and verifies the invariants at the end of every run.</li></ol>" +
      "<p class=\"muted\">Source of truth: PostgreSQL. Redis controls admission and queueing; it is never trusted over the database.</p>";
    root.appendChild(sec);
    return root;
  }

  /* ---------- Event-driven Architecture & CDC Reliability (E01-E18) ---------- */
  var FIXTURES = ["e05-pass", "e04-fail", "e08-inconclusive", "e11-null-stages", "e04-comparison", "e15-relay", "e15-cdc", "e17-faults"];
  function eventIds() {
    var ids = PL.evc.EXPERIMENT_IDS.slice();
    S.scenarios.forEach(function (s) { if (PL.evc.isEventsId(s.id) && ids.indexOf(s.id) < 0) ids.push(s.id); });
    return ids.sort();
  }
  function eventTitle(id) { var m = metaOf(id); return m && m.title ? m.title : id; }
  function lastRunOf(id) {
    var all = [];
    (S.history || []).forEach(function (r) { if (scnId(r.scenario) === id) all.push({ r: r, src: "h" }); });
    (S.recorded || []).forEach(function (r) { if ((scnId(r.scenario) || r.scenarioId) === id) all.push({ r: r, src: "r" }); });
    all.sort(function (a, b) { return String(b.r.startedAt).localeCompare(String(a.r.startedAt)); });
    return all[0] || null;
  }
  function eventRuns(id) {
    var out = [];
    (S.history || []).forEach(function (r) { if (PL.evc.isEventsId(scnId(r.scenario)) && (!id || scnId(r.scenario) === id)) out.push({ key: "h~" + r.runId, r: r, label: "History" }); });
    (S.recorded || []).forEach(function (r) { var sid = scnId(r.scenario) || r.scenarioId; if (PL.evc.isEventsId(sid) && (!id || sid === id)) out.push({ key: "r~" + (r.runId || r.id), r: r, label: "Recorded" }); });
    return out;
  }
  function paramSummary(meta) {
    var p = (meta && meta.params) || [];
    return p.length ? p.map(function (x) { return x.name + (x.min != null && x.max != null ? " " + x.min + "-" + x.max : "") + (x.unit ? " " + x.unit : ""); }).join(", ") : null;
  }
  function faultsOf(meta) {
    var f = meta && meta.faults; if (!f || !f.length) return null;
    return f.map(function (x) { return typeof x === "string" ? x : (x.component ? x.component + ": " : "") + (x.action || x.name || u.fmtAny(x)); }).join("; ");
  }

  function viewEventsArchitecture(exp) {
    S.ctx = null;
    var root = h("div", { class: "page" });
    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: "Event-driven Architecture & CDC Reliability" }), h("h1", { text: "Architecture Explorer" }),
      h("p", { class: "lead", text: "Both pipelines of the event-driven design: CDC cache invalidation (Pipeline A) and domain events through the transactional outbox (Pipeline B). Click a component to inspect it." })));
    PL.ea.create(root, { exp: exp && PL.evc.isEventsId(exp) ? exp : "", titleOf: eventTitle });
    return root;
  }

  function viewEventsRunner(sel) {
    S.ctx = null;
    var root = h("div", { class: "page" });
    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: "Event-driven Architecture & CDC Reliability" }), h("h1", { text: "Experiment Runner" }),
      h("p", { class: "lead", text: "E01 to E18. Select an experiment to set its parameters (within the bounds the orchestrator enforces), start it, follow its stage and stop it. Faults are injected only by the experiments themselves; nothing here accepts a command." })));
    var liveBar = h("p", { class: "ea-liveline", role: "status" }); root.appendChild(liveBar);
    function liveUpd() {
      if (!root.isConnected) { PL.evlive.unsubscribe(liveUpd); return; }
      var ls = PL.evlive.state; liveBar.className = "ea-liveline " + (ls.status === "ok" ? "ok" : "na");
      liveBar.textContent = ls.status === "ok" ? "Live instrumentation connected (GET /api/events/live, " + Object.keys(ls.byKey).length + " components reported)." : ls.status === "unknown" ? "Live instrumentation: reading..." : "Live instrumentation unavailable: " + (ls.error || "no observation") + ".";
    }
    PL.evlive.start(liveUpd); liveUpd();
    var tbl = h("table", { class: "data ev-runner" }, h("thead", null, h("tr", null, ["Experiment", "Last result", "Why not run / notes", "Parameters (bounds)", "Declared faults", ""].map(function (c) { return h("th", { scope: "col", text: c }); }))));
    var tb = h("tbody");
    eventIds().forEach(function (id) {
      var meta = metaOf(id), last = lastRunOf(id), live = S.live && S.live.scenarioId === id ? S.live : null;
      var notRun = !meta || meta.implemented === false || meta.status === "NOT RUN";
      var st = live && live.state ? live.state : last ? last.r.status : "NOT RUN";
      var reason = !meta ? "Not exposed by the orchestrator yet (no descriptor in /api/scenarios)." : (meta.notRunReason || meta.reason || (notRun ? "Marked not implemented by the orchestrator." : last ? "" : "No recorded run yet."));
      tb.appendChild(h("tr", { class: id === sel ? "ev-sel" : "" }, h("th", { scope: "row" }, h("a", { href: "#/events/runner/" + id }, id), " ", h("span", { text: meta && meta.title && meta.title !== id ? meta.title : "" })),
        h("td", null, u.badge(st), last && !live ? h("div", { class: "small muted", text: u.fmtTime(last.r.startedAt) + (last.src === "r" ? " (recorded)" : "") }) : null), h("td", { text: reason }),
        h("td", { class: "small", text: paramSummary(meta) || "n/a" }), h("td", { class: "small", text: faultsOf(meta) || (meta ? "none declared by the descriptor" : "n/a") }),
        h("td", null, h("a", { class: "btn btn-secondary", href: "#/events/runner/" + id, "aria-label": "Select experiment " + id }, id === sel ? "Selected" : "Select"))));
    });
    tbl.appendChild(tb); root.appendChild(h("div", { class: "table-scroll panel" }, tbl));
    if (sel && PL.evc.isEventsId(sel)) {
      var wrap = h("div", { class: "ev-embed" }, metaOf(sel) ? h("h2", { text: sel + " " + eventTitle(sel) }) : null);
      var sv = viewScenario(sel); sv.classList.remove("page"); sv.classList.add("ev-embedded");
      var hd = sv.querySelector(".page-head"); if (hd) hd.remove();
      wrap.appendChild(sv); root.appendChild(wrap);
    } else root.appendChild(h("p", { class: "muted", text: "Select an experiment above." }));
    return root;
  }

  function loadRunByKey(key) {
    var p = String(key || "").split("~"), id = p.slice(1).join("~");
    return (p[0] === "r" ? api.recordedRun(id) : api.run(id));
  }
  function viewEventsCompare(ka, kb) {
    S.ctx = null;
    var root = h("div", { class: "page" });
    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: "Event-driven Architecture & CDC Reliability" }), h("h1", { text: "Compare event runs" }),
      h("p", { class: "lead", text: "Select two runs of the same experiment: before and after, inbox versus unsafe baseline, relay versus CDC, trigger overhead. Differences use only values present in both runs." })));
    var runs = eventRuns(null), selA = h("select", { "aria-label": "Run A" }), selB = h("select", { "aria-label": "Run B" });
    function fill(sel, cur) { sel.appendChild(h("option", { value: "", text: runs.length ? "Select a run..." : "No event runs recorded yet" })); runs.forEach(function (x) { sel.appendChild(h("option", { value: x.key, text: x.label + " · " + scnId(x.r.scenario || x.r.scenarioId) + " · " + (x.r.status || "") + " · " + u.fmtTime(x.r.startedAt) })); }); sel.value = cur || ""; }
    fill(selA, ka); fill(selB, kb);
    var out = h("div", { class: "ev-cmp-out" });
    var go = h("button", { class: "btn btn-primary", type: "button", onclick: function () { if (selA.value && selB.value) location.hash = "#/events/compare/" + encodeURIComponent(selA.value) + "/" + encodeURIComponent(selB.value); } }, "Compare");
    root.appendChild(h("div", { class: "panel btn-row" }, h("label", null, "Run A ", selA), h("label", null, "Run B ", selB), go));
    root.appendChild(out);
    if (ka && kb) {
      out.appendChild(h("p", { class: "muted", text: "Loading both runs..." }));
      Promise.all([loadRunByKey(ka), loadRunByKey(kb)]).then(function (r) {
        u.clear(out);
        if (scnId(r[0].scenario) !== scnId(r[1].scenario)) { out.appendChild(h("p", { class: "err", text: "These runs belong to different experiments (" + scnId(r[0].scenario) + " and " + scnId(r[1].scenario) + ") and cannot be compared." })); return; }
        var host = h("div"); out.appendChild(host); PL.ec.runs(host, r[0], r[1]);
      }, function (e) { u.clear(out); out.appendChild(h("p", { class: "err", text: "Could not load the runs: " + e.message })); });
    }
    return root;
  }

  /* Dev-only: ?fixture=<name>[,<name>] shows hand-written fixtures. Never listed as recorded, never saved. */
  function fixtureNames() { var m = /[?&]fixture=([^&#]*)/.exec(location.search); return m ? decodeURIComponent(m[1]).split(",").filter(function (x) { return /^[a-z0-9-]+$/.test(x); }) : []; }
  function viewFixture() {
    S.ctx = null; S.fixtureActive = true; renderHeader();
    var names = fixtureNames(), root = h("div", { class: "page ev-fixture" });
    root.appendChild(h("header", { class: "page-head" }, h("p", { class: "eyebrow", text: "dev fixture" }), h("h1", { text: "ILLUSTRATIVE FIXTURE, NOT A RECORDED RUN" }),
      h("p", { class: "lead", text: "Hand-written sample data that follows docs/performance-lab/EVENTS_RESULT_SCHEMA.md. Loaded only through the ?fixture= URL parameter; never part of the recorded runs." })));
    var chips = h("div", { class: "chips", role: "group", "aria-label": "Fixtures" });
    FIXTURES.forEach(function (f) { chips.appendChild(h("a", { class: "chip", href: "?fixture=" + f + "#/fixture", "aria-current": names.length === 1 && names[0] === f ? "true" : null }, f)); });
    chips.appendChild(h("a", { class: "chip", href: "?fixture=e15-relay,e15-cdc#/fixture" }, "compare e15-relay with e15-cdc"));
    root.appendChild(chips);
    var box = h("div"); root.appendChild(box);
    if (!names.length) { box.appendChild(h("p", { class: "muted", text: "Choose a fixture above." })); return root; }
    Promise.all(names.slice(0, 2).map(function (n) { return fetch("dev/fixtures/" + n + ".json", { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("fixture " + n + " not found"); return r.json(); }); })).then(function (rs) {
      if (rs.length === 2) { if (scnId(rs[0].scenario) !== scnId(rs[1].scenario)) { box.appendChild(h("p", { class: "err", text: "Different experiments cannot be compared." })); return; } var hh = h("div"); box.appendChild(hh); PL.ec.runs(hh, rs[0], rs[1]); return; }
      var r = rs[0], id = scnId(r.scenario), meta = metaOf(id) || { id: id, title: r.scenario.title, params: [], invariants: [] };
      box.appendChild(h("p", { class: "lead" }, u.badge(r.status, { big: true }), " " + id + " " + (r.scenario.title || "")));
      var rr = h("div", { class: "results recorded" }); box.appendChild(rr);
      PL.rv.create(rr, { scenarioId: id, meta: meta }).update({ meta: meta, scenarioId: id, state: r.status, running: false, kpis: r.kpis || {}, samples: [], result: r, log: r.log || [], live: false }, { force: true });
    }, function (e) { box.appendChild(h("p", { class: "err", text: "Could not load the fixture: " + e.message })); });
    return root;
  }

  /* ---------- boot ---------- */
  function boot() {
    if (fixtureNames().length && !/^#\/fixture/.test(location.hash)) location.hash = "#/fixture";
    renderNav(); renderHeader();
    window.addEventListener("hashchange", route);
    if (fixtureNames().length) route(); /* fixtures need no orchestrator */
    poll().then(function () { return loadHistory(); }).then(function () { if (S.apiUp) pickUpCurrent(); route(); });
    setInterval(poll, 3000);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") { var t = document.querySelector(".chart-tip"); if (t) t.hidden = true; } });
  }
  function grafanaFor(result, scn) { var w = runWindow(result); return grafanaHref(scn || scnId(result.scenario), w[0], w[1]); }
  PL.app = { state: S, route: route, grafanaFor: grafanaFor };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
