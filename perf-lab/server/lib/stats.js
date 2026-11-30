// Small statistics helpers. Percentiles use the nearest-rank method on the observed samples:
// p-th percentile = the value at rank ceil(p/100 * n) of the ascending list (no interpolation).
// An empty input yields null, never 0.

export function percentile(sortedAsc, p) {
  const n = sortedAsc.length;
  if (n === 0) return null;
  const rank = Math.min(n, Math.max(1, Math.ceil((p / 100) * n)));
  return sortedAsc[rank - 1];
}

const round1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);

/** { count, p50, p95, p99, max, min, mean } or null when there are no samples. */
export function summarize(values) {
  const v = values.filter((x) => Number.isFinite(x));
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  let sum = 0;
  for (const x of s) sum += x;
  return {
    count: s.length,
    p50: round1(percentile(s, 50)),
    p95: round1(percentile(s, 95)),
    p99: round1(percentile(s, 99)),
    max: round1(s[s.length - 1]),
    min: round1(s[0]),
    mean: round1(sum / s.length),
  };
}

/**
 * Quantile estimate from cumulative Prometheus histogram buckets [{le, count}] (counts cumulative,
 * ascending le, last may be +Inf). Linear interpolation inside the bucket; an estimate, not an
 * observation. Returns null when there are no observations.
 */
export function bucketQuantile(buckets, q) {
  if (!buckets.length) return null;
  const total = buckets[buckets.length - 1].count;
  if (!(total > 0)) return null;
  const target = q * total;
  let prevLe = 0, prevCount = 0;
  for (const b of buckets) {
    if (b.count >= target) {
      if (!Number.isFinite(b.le)) return prevLe;
      const span = b.count - prevCount;
      if (span <= 0) return b.le;
      return prevLe + ((b.le - prevLe) * (target - prevCount)) / span;
    }
    prevLe = Number.isFinite(b.le) ? b.le : prevLe;
    prevCount = b.count;
  }
  return prevLe;
}
