/* Performance & Reliability Lab: shared helpers (classic script, namespace PL).
 * Safe by construction: all API text goes through esc() or textContent. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});

  var ENT = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ENT[c]; });
  }

  /* Defense in depth: the orchestrator never sends secrets, but a log line is never shown raw. */
  function redact(s) {
    return String(s == null ? "" : s)
      .replace(/Bearer\s+[A-Za-z0-9._~+\/=-]+/gi, "Bearer [redacted]")
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]")
      .replace(/((?:password|secret|passwd|token|authorization|api[_-]?key)["']?\s*[:=]\s*)["']?[^\s,"'}]+/gi, "$1[redacted]")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[redacted-email]");
  }

  var NA = "N/A";
  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function fmtInt(v) { return isNum(v) ? Math.round(v).toLocaleString("en-US") : NA; }
  function fmtNum(v, d) {
    if (!isNum(v)) return NA;
    return v.toLocaleString("en-US", { minimumFractionDigits: d == null ? 0 : d, maximumFractionDigits: d == null ? 1 : d });
  }
  function fmtMs(v) {
    if (!isNum(v)) return NA;
    if (v >= 10000) return (v / 1000).toFixed(1) + " s";
    if (v >= 1000) return (v / 1000).toFixed(2) + " s";
    if (v >= 100) return Math.round(v) + " ms";
    return v.toFixed(1) + " ms";
  }
  function fmtDuration(ms) {
    if (!isNum(ms)) return NA;
    if (ms < 1000) return Math.round(ms) + " ms";
    var s = ms / 1000;
    if (s < 120) return s.toFixed(1) + " s";
    return Math.floor(s / 60) + " min " + Math.round(s % 60) + " s";
  }
  function fmtTime(iso) {
    if (!iso) return NA;
    var d = new Date(iso);
    if (isNaN(d)) return String(iso);
    return d.toLocaleString("en-GB", { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  }
  function fmtShortTime(iso) {
    if (!iso) return NA;
    var d = new Date(iso);
    return isNaN(d) ? String(iso) : d.toLocaleTimeString("en-GB", { hour12: false });
  }
  function fmtAny(v) {
    if (v == null) return NA;
    if (typeof v === "number") return Number.isInteger(v) ? fmtInt(v) : fmtNum(v, 2);
    if (typeof v === "boolean") return v ? "yes" : "no";
    if (typeof v === "object") { try { return JSON.stringify(v); } catch (e) { return "[object]"; } }
    return String(v);
  }

  /* Tiny DOM builder: h("div", {class:"x", onclick:fn}, child, "text", [more]) */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v == null || v === false) return;
        if (k === "class") el.className = v;
        else if (k === "text") el.textContent = v;
        else if (k === "html") el.innerHTML = v; /* only ever called with esc()-built markup */
        else if (k.indexOf("on") === 0 && typeof v === "function") el.addEventListener(k.slice(2), v);
        else if (k === "dataset") Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
        else el.setAttribute(k, v === true ? "" : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === "object" && c.nodeType ? c : document.createTextNode(String(c)));
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); return el; }

  function debounce(fn, ms) {
    var t;
    return function () { var a = arguments, self = this; clearTimeout(t); t = setTimeout(function () { fn.apply(self, a); }, ms); };
  }
  function throttle(fn, ms) {
    var last = 0, timer = null, pending = null;
    return function () {
      var now = Date.now(), self = this; pending = arguments;
      if (now - last >= ms) { last = now; fn.apply(self, pending); }
      else if (!timer) timer = setTimeout(function () { timer = null; last = Date.now(); fn.apply(self, pending); }, ms - (now - last));
    };
  }

  /* Lifecycle vocabulary (SPEC section 2). Icons keep status readable without colour. */
  var STATES = {
    "IDLE": { icon: "○", cls: "idle" },
    "PREPARING TEST DATA": { icon: "◔", cls: "busy" },
    "WARMING UP": { icon: "◑", cls: "busy" },
    "RUNNING": { icon: "▶", cls: "run" },
    "VERIFYING": { icon: "◎", cls: "busy" },
    "PASS": { icon: "✓", cls: "pass" },
    "FAIL": { icon: "✗", cls: "fail" },
    "INCONCLUSIVE": { icon: "?", cls: "inc" },
    "STOPPED": { icon: "■", cls: "stop" },
    "BLOCKED": { icon: "\u26D4", cls: "inc" },
    "NOT RUN": { icon: "–", cls: "idle" },
    "PENDING": { icon: "…", cls: "busy" }
  };
  var TERMINAL = { PASS: 1, FAIL: 1, INCONCLUSIVE: 1, STOPPED: 1, BLOCKED: 1 };
  var ACTIVE = { "PREPARING TEST DATA": 1, "WARMING UP": 1, "RUNNING": 1, "VERIFYING": 1 };
  function badge(state, opts) {
    var s = STATES[state] || { icon: "·", cls: "idle" };
    var el = h("span", { class: "badge badge-" + s.cls + (opts && opts.big ? " badge-big" : "") });
    el.appendChild(h("span", { class: "badge-icon", "aria-hidden": "true", text: s.icon }));
    el.appendChild(document.createTextNode(String(state)));
    return el;
  }
  function badgeHtml(state) {
    var s = STATES[state] || { icon: "·", cls: "idle" };
    return '<span class="badge badge-' + s.cls + '"><span class="badge-icon" aria-hidden="true">' + s.icon + "</span>" + esc(state) + "</span>";
  }

  function getPath(o, path) {
    var cur = o;
    for (var i = 0; i < path.length; i++) { if (cur == null) return undefined; cur = cur[path[i]]; }
    return cur;
  }

  function download(name, text, type) {
    var blob = new Blob([text], { type: type || "application/octet-stream" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  PL.u = {
    esc: esc, redact: redact, NA: NA, isNum: isNum, fmtInt: fmtInt, fmtNum: fmtNum, fmtMs: fmtMs,
    fmtDuration: fmtDuration, fmtTime: fmtTime, fmtShortTime: fmtShortTime, fmtAny: fmtAny,
    h: h, clear: clear, debounce: debounce, throttle: throttle, badge: badge, badgeHtml: badgeHtml,
    STATES: STATES, TERMINAL: TERMINAL, ACTIVE: ACTIVE, getPath: getPath, download: download
  };
})();
