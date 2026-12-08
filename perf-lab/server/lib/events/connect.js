// Kafka Connect REST over loopback (127.0.0.1:8183), allowlisted connector names and a fixed set of operations:
// status, pause, resume, restart. No connector creation, deletion or configuration change.
export const CONNECTORS = Object.freeze(["otc-cache-cdc", "otc-domain-outbox"]);
const ACTIONS = Object.freeze({
  pause: ["PUT", (n) => `/connectors/${n}/pause`],
  resume: ["PUT", (n) => `/connectors/${n}/resume`],
  restart: ["POST", (n) => `/connectors/${n}/restart?includeTasks=true&onlyFailed=false`],
});

export function validConnector(name) { if (!CONNECTORS.includes(name)) throw new Error(`connect allowlist: connector not allowed: ${String(name).slice(0, 60)}`); return name; }
export function validAction(a) { if (!Object.hasOwn(ACTIONS, a)) throw new Error(`connect allowlist: action not allowed: ${String(a).slice(0, 30)}`); return a; }

/** Reduces the Connect status JSON to { state, tasks: [{id,state}], worker }. Pure; tested. */
export function shapeStatus(json) {
  if (!json || typeof json !== "object") return null;
  return { state: json.connector?.state ?? null, worker: json.connector?.worker_id ?? null, tasks: (json.tasks ?? []).map((t) => ({ id: t.id, state: t.state, trace: t.trace ? "has error trace" : undefined })) };
}

export function makeConnect(cfg) {
  const base = cfg.connectUrl ?? "http://127.0.0.1:8183";
  async function call(method, path, timeoutMs = 8000) {
    try {
      const res = await fetch(base + path, { method, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
      return { status: res.status, json };
    } catch (err) { return { status: 0, json: null, error: err.name === "TimeoutError" ? "timeout" : "connection-error" }; }
  }
  return {
    async reachable() { return (await call("GET", "/", 3000)).status === 200; },
    async status(name, timeoutMs = 8000) { const r = await call("GET", `/connectors/${validConnector(name)}/status`, timeoutMs); return r.status === 200 ? shapeStatus(r.json) : null; },
    async statuses() { const out = {}; for (const n of CONNECTORS) out[n] = await this.status(n); return out; },
    async act(name, action) { validConnector(name); validAction(action); const [m, p] = ACTIONS[action]; const r = await call(m, p(name), 15_000); return { status: r.status, ok: r.status >= 200 && r.status < 300 }; },
  };
}
