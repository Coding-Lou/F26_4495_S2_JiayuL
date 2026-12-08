/* Live INSTRUMENTATION for the event-driven section: GET /api/events/live (orchestrator).
 * Honest by construction: a component shows an observed state only when the endpoint returned one for it.
 * A missing endpoint, an error, an unknown component or a field marked unavailable all become "live state
 * unavailable"; a container merely existing is never shown as healthy.
 *
 * Accepted shapes (the endpoint is owned by the orchestrator, so the reader is tolerant):
 *   { at, components: [ { component|id|name, state, observedBy|source, available?, detail?, at? } ] }
 *   { at, components: { "<key>": { state, observedBy, ... } | "<state>" } }
 *   { "<key>": { ... } }                                                                          */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var u = PL.u;

  var st = { status: "unknown", at: null, error: null, byKey: {}, polls: 0 };
  var subs = [], timer = null;

  function lower(x) { return String(x == null ? "" : x).toLowerCase(); }
  function entry(v, rootAt) {
    if (typeof v === "string") v = { state: v };
    if (!v || typeof v !== "object") return null;
    var state = lower(v.state || v.status || "");
    var unavailable = v.available === false || v.unavailable === true || state === "unavailable" || state === "" || v.error != null;
    return { state: unavailable ? null : state, text: v.text || null, observedBy: v.observedBy || v.source || null, at: v.at || v.observedAt || rootAt || null, detail: v.detail || v.note || (v.error ? String(v.error) : null), reason: unavailable ? (v.reason || v.error || v.detail || "the endpoint marks this field unavailable") : null };
  }
  /* Orchestrator shape (perf-lab/server/lib/events/live.js): every leaf is { value, status: observed|unavailable, source, note? }. */
  function leafOk(f) { return f && f.status === "observed"; }
  function leafWhy(f) { return f ? (f.note || f.source || "unavailable") : "not reported"; }
  function fromOrchestrator(p) {
    var by = {}, at = p.at || null;
    function put(k, state, text, by_, detail, reason) { by[k] = { state: state, text: text || null, observedBy: by_ || null, at: at, detail: detail || null, reason: state || text ? null : (reason || "unavailable") }; }
    var conns = (p.connect && p.connect.connectors) || {};
    Object.keys(conns).forEach(function (n) {
      var f = conns[n];
      if (!leafOk(f)) { put(n, null, null, f && f.source, null, leafWhy(f)); return; }
      var st = lower(f.value && f.value.state), tasks = (f.value && f.value.tasks) || [];
      put(n, st || null, null, f.source, tasks.length ? tasks.map(function (t) { return "task " + t.id + ": " + lower(t.state); }).join(", ") : null, "no connector state in the answer");
    });
    var br = p.kafka && p.kafka.brokers;
    if (leafOk(br)) put("kafka", br.value > 0 ? "running" : "unknown", null, br.source, br.value + " broker(s) reported by the exporter" + (br.value > 0 ? "" : " (none seen)")); else put("kafka", null, null, br && br.source, null, leafWhy(br));
    Object.keys(p.slots || {}).forEach(function (s) {
      var x = p.slots[s], a = x.active, parts = [];
      if (leafOk(x.lagBytes)) parts.push("lag " + x.lagBytes.value + " B"); if (leafOk(x.retainedWalBytes)) parts.push("retained WAL " + x.retainedWalBytes.value + " B");
      if (leafOk(a)) put(s, a.value ? "running" : "stopped", null, a.source, (a.value ? "slot active" : "slot inactive: no connector attached") + (parts.length ? "; " + parts.join("; ") : "")); else put(s, null, null, a && a.source, null, leafWhy(a));
    });
    var reps = p.replicas || [], seen = reps.filter(function (r) { return leafOk(r.cdcConsumer); });
    var lagG = p.consumerGroups && p.consumerGroups["cache-invalidation"], lagTxt = leafOk(lagG) ? "; group lag " + lagG.value + " records" : "";
    if (seen.length) {
      var present = seen.filter(function (r) { return r.cdcConsumer.value && r.cdcConsumer.value.present; }).length;
      put("cdc-consumer", present === seen.length ? "running" : present === 0 ? "stopped" : "degraded", null, seen[0].cdcConsumer.source, present + " of " + seen.length + " replicas report a CDC consumer" + lagTxt);
    } else put("cdc-consumer", null, null, null, null, "no replica answered its lab state endpoint");
    var modes = reps.filter(function (r) { return leafOk(r.invalidationMode); });
    if (modes.length) put("replicas", null, modes.map(function (r) { return r.name + " " + r.invalidationMode.value; }).join(", "), modes[0].invalidationMode.source); else put("replicas", null, null, null, null, "no replica answered");
    var ns = p.notificationService, ls = ns && ns.listener;
    if (leafOk(ls)) { var v = ls.value, s2 = typeof v === "string" ? lower(v) : typeof v === "boolean" ? (v ? "running" : "stopped") : v && typeof v === "object" ? lower(v.state || (v.running === true ? "running" : v.running === false ? "stopped" : "")) : ""; put("notification-service", s2 || null, null, ls.source, s2 ? null : "listener value not recognised: " + JSON.stringify(v).slice(0, 80), "listener value not recognised"); } else put("notification-service", null, null, ls && ls.source, null, leafWhy(ls));
    var rows = p.outbox && p.outbox.rows, old = p.outbox && p.outbox.oldestAgeSeconds;
    if (leafOk(rows)) put("outbox", null, rows.value + " rows" + (leafOk(old) ? ", " + Math.round(old.value) + " s old" : ""), rows.source); else put("outbox", null, null, rows && rows.source, null, leafWhy(rows));
    return { at: at, byKey: by };
  }

  function normalize(p) {
    if (p && (p.connect || p.slots || p.consumerGroups || p.notificationService)) return fromOrchestrator(p);
    var by = {}, rootAt = p && (p.at || p.observedAt) || null;
    var src = p && (p.components || p.states || p);
    if (Array.isArray(src)) src.forEach(function (it) { var k = it && (it.component || it.id || it.name); if (k) { var e = entry(it, rootAt); if (e) by[lower(k)] = e; } });
    else if (src && typeof src === "object") Object.keys(src).forEach(function (k) { if (k === "at" || k === "observedAt") return; var e = entry(src[k], rootAt); if (e) by[lower(k)] = e; });
    return { at: rootAt, byKey: by };
  }
  function notify() { subs.slice().forEach(function (f) { try { f(st); } catch (e) { /* ignore */ } }); }

  var absentAt = 0;
  function poll() {
    /* An endpoint that answered 404 is asked again only every 20 s (one quiet probe, not a 3 s stream of 404s). */
    if (absentAt && Date.now() - absentAt < 20000) return Promise.resolve();
    return PL.api.eventsLive().then(function (p) {
      var n = normalize(p);
      absentAt = 0; st.status = Object.keys(n.byKey).length ? "ok" : "unavailable"; st.at = n.at || new Date().toISOString(); st.byKey = n.byKey; st.error = st.status === "ok" ? null : "the endpoint returned no component states";
    }, function (e) {
      st.status = "unavailable"; st.byKey = {}; st.at = null; if (e && e.status === 404) absentAt = Date.now();
      st.error = e && e.status === 404 ? "GET /api/events/live is not offered by this orchestrator" : (e && e.message) || "request failed";
    }).then(function () { st.polls++; notify(); });
  }
  function start(fn) {
    if (fn) subs.push(fn);
    if (!timer) { poll(); timer = setInterval(function () { if (!subs.length) { stop(); return; } poll(); }, 3000); }
    else if (fn) fn(st);
  }
  function unsubscribe(fn) { subs = subs.filter(function (x) { return x !== fn; }); if (!subs.length) stop(); }
  function stop() { clearInterval(timer); timer = null; }
  /* Returns the first observation for any of the keys, or null. */
  function lookup(keys) {
    for (var i = 0; i < (keys || []).length; i++) { var e = st.byKey[lower(keys[i])]; if (e) return Object.assign({ key: keys[i] }, e); }
    return null;
  }
  PL.evlive = { state: st, start: start, unsubscribe: unsubscribe, lookup: lookup, normalize: normalize, pollNow: poll };
})();
