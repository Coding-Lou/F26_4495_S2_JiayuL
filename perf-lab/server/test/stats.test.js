// Logic tests for the statistics helpers (synthetic input; not experiment data).
import test from "node:test";
import assert from "node:assert/strict";
import { percentile, summarize, bucketQuantile } from "../lib/stats.js";

test("nearest-rank percentiles", () => {
  const v = Array.from({ length: 100 }, (_, i) => i + 1);
  assert.equal(percentile(v, 50), 50);
  assert.equal(percentile(v, 95), 95);
  assert.equal(percentile(v, 99), 99);
  assert.equal(percentile(v, 100), 100);
  assert.equal(percentile([7], 99), 7);
  assert.equal(percentile([], 50), null);
});

test("summarize ignores non-finite values and returns null for no data (never 0)", () => {
  assert.equal(summarize([]), null);
  assert.equal(summarize([NaN, undefined]), null);
  const s = summarize([30, 10, 20, 40]);
  assert.equal(s.count, 4);
  assert.equal(s.p50, 20);
  assert.equal(s.max, 40);
  assert.equal(s.min, 10);
  assert.equal(s.mean, 25);
});

test("bucketQuantile interpolates inside the bucket and handles empty histograms", () => {
  const b = [{ le: 0.1, count: 10 }, { le: 0.5, count: 90 }, { le: Infinity, count: 100 }];
  assert.ok(Math.abs(bucketQuantile(b, 0.5) - 0.1 - (0.4 * (50 - 10)) / 80) < 1e-9);
  assert.equal(bucketQuantile([], 0.5), null);
  assert.equal(bucketQuantile([{ le: 1, count: 0 }], 0.5), null);
});
