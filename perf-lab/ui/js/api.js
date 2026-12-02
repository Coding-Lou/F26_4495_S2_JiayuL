/* Orchestrator API client and SSE client. The browser only ever talks to the orchestrator (same origin,
 * loopback). No credentials exist on the page: nothing here handles a token, header or secret. */
(function () {
  "use strict";
  var PL = (window.PL = window.PL || {});
  var BASE = location.protocol === "file:" ? "http://127.0.0.1:8099" : "";

  function ApiError(status, message, body) {
    var e = new Error(message); e.name = "ApiError"; e.status = status; e.body = body; return e;
  }

  function request(method, path, body, opts) {
    opts = opts || {};
    var ctl = new AbortController();
    var timer = setTimeout(function () { ctl.abort(); }, opts.timeout || 15000);
    var init = { method: method, signal: ctl.signal, headers: { Accept: "application/json" }, cache: "no-store" };
    if (body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
    return fetch(BASE + path, init).then(function (res) {
      clearTimeout(timer);
      return res.text().then(function (txt) {
        var json = null;
        if (txt) { try { json = JSON.parse(txt); } catch (e) { json = null; } }
        if (!res.ok) {
          var msg = (json && (json.error || json.message)) || ("HTTP " + res.status);
          throw ApiError(res.status, String(msg), json);
        }
        return json;
      });
    }, function (err) {
      clearTimeout(timer);
      throw ApiError(0, err && err.name === "AbortError" ? "Request timed out" : "Orchestrator not reachable", null);
    });
  }

  PL.api = {
    BASE: BASE,
    health: function () { return request("GET", "/api/health"); },
    scenarios: function () { return request("GET", "/api/scenarios"); },
    current: function () { return request("GET", "/api/runs/current"); },
    runs: function () { return request("GET", "/api/runs"); },
    run: function (id) { return request("GET", "/api/runs/" + encodeURIComponent(id), undefined, { timeout: 30000 }); },
    start: function (scenario, params) { return request("POST", "/api/runs", { scenario: scenario, params: params }); },
    stop: function (id) { return request("POST", "/api/runs/" + encodeURIComponent(id) + "/stop", {}); },
    compare: function (a, b) { return request("GET", "/api/compare?a=" + encodeURIComponent(a) + "&b=" + encodeURIComponent(b)); },
    /* Optional live instrumentation of the event-driven stack; any failure means "live state unavailable". */
    eventsLive: function () { return request("GET", "/api/events/live", undefined, { timeout: 6000 }); },
    /* Optional endpoint: absent -> null, never an error for the UI. */
    recorded: function () {
      if (PL.api._noRecorded) return Promise.resolve(null); /* asked once: avoid repeated 404s */
      return request("GET", "/api/recorded").then(function (x) { return x; }, function (e) { if (e.status === 404 || e.status === 501) { PL.api._noRecorded = true; return null; } throw e; });
    },
    recordedRun: function (id) { return request("GET", "/api/recorded/" + encodeURIComponent(id), undefined, { timeout: 30000 }); },
    exportUrl: function (id, format) { return BASE + "/api/runs/" + encodeURIComponent(id) + "/export?format=" + encodeURIComponent(format); },
    ApiError: ApiError
  };

  /* ---------- SSE with reconnect (?from=<seq>) and de-duplication ---------- */
  function connect(runId, handlers) {
    var closed = false, es = null, lastSeq = -1, retry = 0, timer = null, finished = false;
    function url() { return BASE + "/api/runs/" + encodeURIComponent(runId) + "/events" + (lastSeq >= 0 ? "?from=" + lastSeq : ""); }
    var NAMES = ["state", "progress", "sample", "kpi", "log", "done"];

    function open() {
      if (closed) return;
      es = new EventSource(url());
      handlers.status && handlers.status(retry ? "reconnecting" : "connecting");
      es.onopen = function () { retry = 0; handlers.status && handlers.status("connected"); };
      NAMES.forEach(function (name) {
        es.addEventListener(name, function (ev) {
          var data = null;
          try { data = JSON.parse(ev.data); } catch (e) { return; }
          var seq = ev.lastEventId !== "" && ev.lastEventId != null ? Number(ev.lastEventId) : (name !== "sample" && data && typeof data.seq === "number" ? data.seq : NaN);
          if (isFinite(seq)) {
            if (seq <= lastSeq) return; /* already handled (reconnect overlap) */
            lastSeq = seq;
          }
          if (name === "done") finished = true;
          try { handlers.event(name, data, seq); } catch (e) { if (window.console) console.error("handler failed", e); }
          if (name === "done") close();
        });
      });
      es.onerror = function () {
        if (closed || finished) return;
        try { es.close(); } catch (e) { /* ignore */ }
        retry++;
        handlers.status && handlers.status("reconnecting");
        var wait = Math.min(5000, 500 * Math.pow(2, Math.min(retry, 4)));
        clearTimeout(timer);
        timer = setTimeout(open, wait);
        if (retry === 6 && handlers.stalled) handlers.stalled();
      };
    }
    function close() { closed = true; clearTimeout(timer); if (es) { try { es.close(); } catch (e) { /* ignore */ } } handlers.status && handlers.status("closed"); }
    open();
    return { close: close, lastSeq: function () { return lastSeq; } };
  }
  PL.sse = { connect: connect };
})();
