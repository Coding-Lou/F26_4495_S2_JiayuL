// S04 High concurrency: arrival-rate load against POST /api/group-events/{id}/registrations.
// Run by the orchestrator through the lab's k6 compose service; tokens and event ids come from a plan
// file written (mode 0600, git-ignored) just before the run and deleted after it. Never prints a token.
//
// Plan (users x events pairs): iteration i joins user (i mod users) to event floor(i / users) for i < pairs
// ("first" requests: accepted responses equal distinct admitted participants). Iterations beyond the pairs
// repeat the pairs: those are duplicate joins (idempotent 200/202 or a repeated 409) and are counted
// separately, so extra arrival rate adds load without disturbing the per-event accounting.
import http from "k6/http";
import { check } from "k6";
import { Counter } from "k6/metrics";
import { SharedArray } from "k6/data";
import exec from "k6/execution";

const BASE = __ENV.BASE_URL || "http://edge";
const PLAN_FILE = __ENV.PLAN_FILE || "/results/.k6/s04-plan.json";
const RATE = Math.max(1, Number(__ENV.RATE || 20));
const RAMP_S = Number(__ENV.RAMP_S || 0);
const DURATION_S = Math.max(1, Number(__ENV.DURATION_S || 30));
const MAX_VUS = Math.max(1, Number(__ENV.MAX_VUS || 200));

const planData = new SharedArray("plan", () => [JSON.parse(open(PLAN_FILE))]);
const plan = planData[0];
const tokens = plan.tokens;
const events = plan.events;
const USERS = tokens.length;
const PAIRS = USERS * events.length;

const accepted = new Counter("join_accepted");           // 202 / 200
const full = new Counter("join_rejected_full");           // 409 FULL
const otherRejection = new Counter("join_rejected_other"); // 409 NOT_OPEN / CLOSED / CANCELLED
const infra = new Counter("join_infra_error");            // 5xx, timeout, connection error
const unexpected = new Counter("join_unexpected_4xx");    // 401 / 403 / 404 / 400 ...
const dupAccepted = new Counter("dup_accepted");
const dupRejected = new Counter("dup_rejected");
const dupInfra = new Counter("dup_infra_error");
const acceptedByEvent = events.map((_, i) => new Counter(`accepted_e${i}`));
const infraByEvent = events.map((_, i) => new Counter(`infra_e${i}`));

const stages = RAMP_S > 0
  ? [{ target: RATE, duration: `${RAMP_S}s` }, { target: RATE, duration: `${DURATION_S}s` }]
  : [{ target: RATE, duration: `${DURATION_S}s` }];

export const options = {
  scenarios: {
    s04: {
      executor: "ramping-arrival-rate",
      startRate: RAMP_S > 0 ? 1 : RATE,
      timeUnit: "1s",
      // enough pre-allocated VUs for ~3 s of response time at the target rate: dynamic VU start-up would drop iterations
      preAllocatedVUs: Math.min(MAX_VUS, Math.max(20, Math.ceil(RATE * 3))),
      maxVUs: MAX_VUS,
      stages,
    },
  },
  summaryTrendStats: ["min", "med", "avg", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const n = exec.scenario.iterationInTest;
  const dup = n >= PAIRS;
  const i = n % PAIRS;
  const user = i % USERS;
  const ev = Math.floor(i / USERS);
  const res = http.post(`${BASE}/api/group-events/${events[ev]}/registrations`, null, {
    headers: { Authorization: `Bearer ${tokens[user]}`, Accept: "application/json" },
    tags: { name: "join" },
    timeout: "30s",
  });
  const s = res.status;
  // A check passes for every answer the system is allowed to give: 2xx and the business 409s count as
  // passed; only 5xx, timeouts and connection errors (status 0) fail it. Expected rejections are not failures.
  check(res, { "no infrastructure error (5xx / timeout)": (r) => r.status > 0 && r.status < 500 });
  if (dup) {
    if (s === 202 || s === 200) dupAccepted.add(1);
    else if (s === 0 || s >= 500) dupInfra.add(1);
    else dupRejected.add(1);
    return;
  }
  if (s === 202 || s === 200) { accepted.add(1); acceptedByEvent[ev].add(1); }
  else if (s === 409) {
    let code = "";
    try { code = res.json("code"); } catch (e) { code = ""; }
    if (code === "FULL") full.add(1); else otherRejection.add(1);
  } else if (s === 0 || s >= 500) { infra.add(1); infraByEvent[ev].add(1); }
  else unexpected.add(1);
}

function val(m, k) { return m && m.values && m.values[k] !== undefined ? m.values[k] : null; }

export function handleSummary(data) {
  const m = data.metrics;
  const out = {
    testRunDurationMs: data.state ? data.state.testRunDurationMs : null,
    plan: { users: USERS, events: events.length, pairs: PAIRS, rate: RATE, rampSec: RAMP_S, durationSec: DURATION_S, maxVus: MAX_VUS },
    http_reqs: { count: val(m.http_reqs, "count"), rate: val(m.http_reqs, "rate") },
    http_req_duration: { min: val(m.http_req_duration, "min"), p50: val(m.http_req_duration, "med"), avg: val(m.http_req_duration, "avg"), p90: val(m.http_req_duration, "p(90)"), p95: val(m.http_req_duration, "p(95)"), p99: val(m.http_req_duration, "p(99)"), max: val(m.http_req_duration, "max") },
    dropped_iterations: val(m.dropped_iterations, "count") || 0,
    iterations: val(m.iterations, "count"),
    vus_max: val(m.vus_max, "max"),
    counters: {
      accepted: val(m.join_accepted, "count") || 0, rejected_full: val(m.join_rejected_full, "count") || 0,
      rejected_other: val(m.join_rejected_other, "count") || 0, infra: val(m.join_infra_error, "count") || 0, unexpected: val(m.join_unexpected_4xx, "count") || 0,
    },
    duplicates: { accepted: val(m.dup_accepted, "count") || 0, rejected: val(m.dup_rejected, "count") || 0, infra: val(m.dup_infra_error, "count") || 0 },
    acceptedByEvent: events.map((_, i) => val(m[`accepted_e${i}`], "count") || 0),
    infraByEvent: events.map((_, i) => val(m[`infra_e${i}`], "count") || 0),
  };
  return { stdout: "\n@@K6SUMMARY@@" + JSON.stringify(out) + "\n" };
}
