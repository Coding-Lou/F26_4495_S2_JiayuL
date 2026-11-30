// Scrapes the activity-service Prometheus endpoint (published on loopback by the lab overlay) for a few
// application-wide counters/histograms. These are labelled as application-wide in results: they are not
// scoped to one run, only differenced across it. Unreachable endpoint or missing metric -> null (N/A).
import { bucketQuantile } from "./stats.js";

export function parseProm(text) {
  const samples = [];
  for (const line of text.split("\n")) {
    if (!line || line[0] === "#") continue;
    const m = line.match(/^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{([^}]*)\})?\s+(\S+)/);
    if (!m) continue;
    const labels = {};
    if (m[2]) for (const p of m[2].matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g)) labels[p[1]] = p[2];
    const v = m[3] === "+Inf" ? Infinity : Number(m[3]);
    samples.push({ name: m[1], labels, value: v });
  }
  return samples;
}

export async function scrape(cfg) {
  try {
    const res = await fetch(`${cfg.activityBase}/actuator/prometheus`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return null;
    return parseProm(await res.text());
  } catch { return null; }
}

const sum = (samples, name, where = () => true) => {
  const m = samples.filter((s) => s.name === name && where(s.labels));
  return m.length ? m.reduce((a, s) => a + s.value, 0) : null;
};

/** Reduce a scrape to the numbers the lab uses. */
export function digest(samples) {
  if (!samples) return null;
  const buckets = samples.filter((s) => s.name === "groupevent_registration_latency_seconds_bucket")
    .map((s) => ({ le: s.labels.le === "+Inf" ? Infinity : Number(s.labels.le), count: s.value })).sort((a, b) => a.le - b.le);
  return {
    admission: sum(samples, "groupevent_admission_total"),
    admissionByOutcome: Object.fromEntries(samples.filter((s) => s.name === "groupevent_admission_total").map((s) => [s.labels.outcome, s.value])),
    compensationApplied: sum(samples, "groupevent_compensation_total", (l) => l.result === "applied"),
    compensationTotal: sum(samples, "groupevent_compensation_total"),
    reclaimed: sum(samples, "groupevent_fulfillment_reclaimed_total"),
    retries: sum(samples, "groupevent_fulfillment_retries_total"),
    deadLettered: sum(samples, "groupevent_fulfillment_dead_lettered_total"),
    failedFulfilment: sum(samples, "groupevent_fulfillment_failed_total"),
    latencyBuckets: buckets,
    latencyCount: sum(samples, "groupevent_registration_latency_seconds_count"),
  };
}

export const delta = (a, b) => (a === null || a === undefined || b === null || b === undefined ? null : b - a);

/** Server-side admission->commit latency quantiles (ms) from the histogram delta between two digests. */
export function latencyQuantilesMs(pre, post) {
  if (!pre || !post || !post.latencyBuckets.length) return null;
  const preMap = new Map(pre.latencyBuckets.map((b) => [b.le, b.count]));
  const d = post.latencyBuckets.map((b) => ({ le: b.le, count: b.count - (preMap.get(b.le) ?? 0) }));
  const total = d[d.length - 1].count;
  if (!(total > 0)) return null;
  const q = (p) => { const v = bucketQuantile(d, p); return v === null ? null : Math.round(v * 1000 * 10) / 10; };
  return { count: total, p50: q(0.5), p95: q(0.95), p99: q(0.99) };
}
