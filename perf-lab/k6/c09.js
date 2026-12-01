// C09 hot-key benchmark: a constant arrival rate of GET /api/group-events/{id} for ONE event against ONE
// activity-service replica (container to container, no edge). No credentials: the read is public.
// Run by the orchestrator through the lab's k6 compose service; prints a machine-readable summary.
import http from "k6/http";
import { check } from "k6";

const TARGET = __ENV.TARGET;
const EVENT_ID = __ENV.EVENT_ID;
const RATE = Math.max(1, Number(__ENV.RATE || 300));
const DURATION_S = Math.max(1, Number(__ENV.DURATION_S || 20));
const MAX_VUS = Math.max(10, Number(__ENV.MAX_VUS || 200));

export const options = {
  scenarios: {
    c09: {
      executor: "constant-arrival-rate",
      rate: RATE,
      timeUnit: "1s",
      duration: `${DURATION_S}s`,
      preAllocatedVUs: Math.min(MAX_VUS, Math.max(20, Math.ceil(RATE / 4))),
      maxVUs: MAX_VUS,
    },
  },
  summaryTrendStats: ["min", "med", "avg", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const res = http.get(`${TARGET}/api/group-events/${EVENT_ID}`, { headers: { Accept: "application/json" }, tags: { name: "event_detail" }, timeout: "10s" });
  check(res, { "status 200": (r) => r.status === 200 });
}

const val = (m, k) => (m && m.values && m.values[k] !== undefined ? m.values[k] : null);

export function handleSummary(data) {
  const m = data.metrics;
  const out = {
    plan: { rate: RATE, durationSec: DURATION_S, maxVus: MAX_VUS },
    http_reqs: { count: val(m.http_reqs, "count"), rate: val(m.http_reqs, "rate") },
    http_req_duration: { min: val(m.http_req_duration, "min"), p50: val(m.http_req_duration, "med"), avg: val(m.http_req_duration, "avg"), p90: val(m.http_req_duration, "p(90)"), p95: val(m.http_req_duration, "p(95)"), p99: val(m.http_req_duration, "p(99)"), max: val(m.http_req_duration, "max") },
    failed: { rate: val(m.http_req_failed, "rate"), fails: val(m.http_req_failed, "passes") },
    checks: { passes: val(m.checks, "passes"), fails: val(m.checks, "fails") },
    dropped_iterations: val(m.dropped_iterations, "count") || 0,
    vus_max: val(m.vus_max, "max"),
  };
  return { stdout: "\n@@K6SUMMARY@@" + JSON.stringify(out) + "\n" };
}
