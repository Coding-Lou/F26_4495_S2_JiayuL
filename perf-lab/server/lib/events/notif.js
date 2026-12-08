// HTTP client of the notification-service lab endpoints (/internal/perf-lab/events/**). Fixed list of operations;
// the lab key is only ever sent as a header and never logged or stored.
import { assertUuid } from "../env.js";
import { parseProm } from "../metrics.js";

export const FAULT_MODES = Object.freeze(["NONE", "TRANSIENT_ERROR", "PERMANENT_ERROR", "CRASH_BEFORE_COMMIT", "CRASH_AFTER_COMMIT"]);

export function makeNotif(cfg) {
  const base = cfg.notificationUrl ?? process.env.PERF_LAB_NOTIFICATION_URL ?? "http://127.0.0.1:8087";
  const root = `${base}/internal/perf-lab/events`;
  async function call(method, path, body, timeoutMs = 20_000) {
    try {
      const res = await fetch(root + path, { method, headers: { "X-Perf-Lab-Key": cfg.faultKey, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
      return { status: res.status, json };
    } catch (err) { return { status: 0, json: null, error: err.name === "TimeoutError" ? "timeout" : "connection-error" }; }
  }
  const int = (v, min, max, name) => { if (!Number.isInteger(v) || v < min || v > max) throw new Error(`${name} must be an integer in [${min}, ${max}]`); return v; };
  return {
    configured: Boolean(cfg.faultKey),
    state: (timeoutMs = 20_000) => call("GET", "/state", undefined, timeoutMs),
    pause: () => call("POST", "/pause"),
    resume: () => call("POST", "/resume"),
    strategy: (s) => { if (!["INBOX", "UNSAFE_NO_INBOX"].includes(s)) throw new Error("strategy not allowed"); return call("POST", "/strategy", { strategy: s }); },
    publish: ({ count = 1, duplicates = 0 }) => call("POST", `/publish?count=${int(count, 1, 1000, "count")}&duplicates=${int(duplicates, 0, 2000, "duplicates")}&schemaVersion=1`, undefined, 60_000),
    /** Arms a counted fault (crash modes apply once, are not persisted and must be re-armed after a restart). */
    faults: (mode, count = 1) => { if (!FAULT_MODES.includes(mode)) throw new Error("fault mode not allowed"); return call("POST", "/faults", { mode, count: int(count, 1, 1000, "count") }); },
    publishPoison: () => call("POST", "/publish-poison"),
    /** Replays ONE dead-lettered record (partition, offset of events.Registration.DLT); the service itself refuses anything not marked synthetic. */
    replay: (partition, offset) => call("POST", `/replay?partition=${int(partition, 0, 63, "partition")}&offset=${int(offset, 0, Number.MAX_SAFE_INTEGER, "offset")}`, undefined, 60_000),
    /** The consumer's meters from the service's own actuator endpoint: { events: {outcome: n}, retries } (null when unreachable). */
    async metrics(timeoutMs = 5000) {
      try {
        const res = await fetch(`${base}/actuator/prometheus`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return null;
        return metricsOf(parseProm(await res.text()));
      } catch { return null; }
    },
    participation: (groupEventId) => call("GET", `/participation?groupEventId=${assertUuid(groupEventId)}`),
  };
}

/** Samples of the notification-service scrape -> { events: { processed, duplicate, failed, dlt, invalid }, retries, inboxRows }. Pure; tested. */
export function metricsOf(samples) {
  const events = {};
  for (const s of samples) if (s.name === "otc_consumer_events_total" && s.labels.outcome) events[s.labels.outcome] = s.value;
  const one = (name) => samples.find((s) => s.name === name)?.value ?? null;
  return { events, retries: one("otc_consumer_retries_total"), inboxRows: one("otc_consumer_inbox_rows") };
}
