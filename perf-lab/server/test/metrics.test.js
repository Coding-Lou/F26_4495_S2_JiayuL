import test from "node:test";
import assert from "node:assert/strict";
import { parseProm, digest, latencyQuantilesMs, delta } from "../lib/metrics.js";

const text = (c) => `# TYPE groupevent_compensation_total counter
groupevent_compensation_total{path="failure",result="applied"} ${c}
groupevent_compensation_total{path="failure",result="skipped"} 2
groupevent_admission_total{outcome="admitted"} 5
groupevent_registration_latency_seconds_bucket{le="0.5"} ${c}
groupevent_registration_latency_seconds_bucket{le="+Inf"} ${c * 2}
groupevent_registration_latency_seconds_count ${c * 2}
`;

test("parse and digest a Prometheus exposition (synthetic text)", () => {
  const d = digest(parseProm(text(4)));
  assert.equal(d.compensationApplied, 4);
  assert.equal(d.compensationTotal, 6);
  assert.equal(d.admissionByOutcome.admitted, 5);
  assert.equal(d.reclaimed, null); // a metric that does not exist is N/A, not 0
  assert.equal(digest(null), null);
});

test("delta and latency quantiles from histogram differences", () => {
  const a = digest(parseProm(text(0))), b = digest(parseProm(text(10)));
  assert.equal(delta(a.compensationApplied, b.compensationApplied), 10);
  assert.equal(delta(null, 3), null);
  const q = latencyQuantilesMs(a, b);
  assert.equal(q.count, 20);
  assert.ok(q.p50 > 0 && q.p50 <= 500);
});
