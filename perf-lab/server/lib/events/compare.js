// Statistics for comparing two independent sets of timing samples (experiments E15 and E18). Pure functions, seeded
// randomness (a bootstrap is repeatable), no assumption about which side is faster: the caller states the
// direction from the data and a difference counts as resolved only when the evidence says so.

export const median = (xs) => {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** Nearest-rank percentile of an unsorted list (null when empty). */
export function pct(xs, p) {
  const v = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length, Math.max(1, Math.ceil((p / 100) * v.length))) - 1];
}

export const mean = (xs) => { const v = xs.filter((x) => Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };

/** mulberry32: a small seeded generator in [0, 1). */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** erfc with a relative error below 1.2e-7 everywhere (Numerical Recipes, Chebyshev fit). */
export function erfc(x) {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
const normalUpper = (z) => 0.5 * erfc(z / Math.SQRT2);

/**
 * Two-sided Mann-Whitney U test, normal approximation with tie correction and continuity correction (adequate for
 * n >= 20 per side). Returns { u, z, p, nA, nB } or null when a side has fewer than 2 values.
 */
export function mannWhitney(a, b) {
  const A = a.filter((x) => Number.isFinite(x)), B = b.filter((x) => Number.isFinite(x));
  const nA = A.length, nB = B.length;
  if (nA < 2 || nB < 2) return null;
  const all = [...A.map((v) => ({ v, g: 0 })), ...B.map((v) => ({ v, g: 1 }))].sort((x, y) => x.v - y.v);
  const N = all.length;
  let rankSumA = 0, tieTerm = 0;
  for (let i = 0; i < N;) {
    let j = i;
    while (j + 1 < N && all[j + 1].v === all[i].v) j++;
    const t = j - i + 1, avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) if (all[k].g === 0) rankSumA += avgRank;
    tieTerm += t * t * t - t;
    i = j + 1;
  }
  const uA = rankSumA - (nA * (nA + 1)) / 2;
  const mu = (nA * nB) / 2;
  const variance = ((nA * nB) / 12) * (N + 1 - tieTerm / (N * (N - 1)));
  if (!(variance > 0)) return { u: uA, z: 0, p: 1, nA, nB };
  const z = Math.max(0, Math.abs(uA - mu) - 0.5) / Math.sqrt(variance);
  return { u: uA, z, p: Math.min(1, 2 * normalUpper(z)), nA, nB };
}

/**
 * Percentile-bootstrap interval of median(b) - median(a): resample each side with replacement `iterations` times.
 * Returns { diff, lo, hi, level } (level = 1 - alpha) or null when a side is empty.
 */
export function bootstrapMedianDiff(a, b, { iterations = 2000, seed = 20261201, alpha = 0.05 } = {}) {
  const A = a.filter((x) => Number.isFinite(x)), B = b.filter((x) => Number.isFinite(x));
  if (!A.length || !B.length) return null;
  const rnd = mulberry32(seed);
  const draw = (src) => { const out = new Array(src.length); for (let i = 0; i < src.length; i++) out[i] = src[Math.floor(rnd() * src.length)]; return out; };
  const diffs = [];
  for (let k = 0; k < iterations; k++) diffs.push(median(draw(B)) - median(draw(A)));
  diffs.sort((x, y) => x - y);
  const at = (q) => diffs[Math.min(diffs.length - 1, Math.max(0, Math.floor(q * diffs.length)))];
  return { diff: median(B) - median(A), lo: at(alpha / 2), hi: at(1 - alpha / 2), level: 1 - alpha };
}

/** Hodges-Lehmann shift estimate: the median of all pairwise differences b_j - a_i (sampled when the product is large). */
export function hodgesLehmann(a, b, { cap = 60_000, seed = 7 } = {}) {
  const A = a.filter((x) => Number.isFinite(x)), B = b.filter((x) => Number.isFinite(x));
  if (!A.length || !B.length) return null;
  const diffs = [];
  if (A.length * B.length <= cap) { for (const x of A) for (const y of B) diffs.push(y - x); }
  else { const rnd = mulberry32(seed); for (let k = 0; k < cap; k++) diffs.push(B[Math.floor(rnd() * B.length)] - A[Math.floor(rnd() * A.length)]); }
  return median(diffs);
}

const rnd = (d) => (x) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const r3 = rnd(3);

/**
 * The comparison the experiments report: sample sizes, medians, the difference b - a with its bootstrap interval, the
 * Mann-Whitney p-value and the Hodges-Lehmann estimate. `resolved` is true only when the interval excludes 0 AND
 * p < `pLimit`; the direction is `b slower` / `b faster` from the sign, never assumed.
 */
export function compareSamples(a, b, { pLimit = 0.01, iterations = 2000, seed, digits = 1 } = {}) {
  const r1 = rnd(digits);
  const ci = bootstrapMedianDiff(a, b, { iterations, ...(seed !== undefined ? { seed } : {}) });
  const mw = mannWhitney(a, b);
  if (!ci || !mw) return { nA: a.length, nB: b.length, resolved: false, reason: "too few samples" };
  const excludesZero = ci.lo > 0 || ci.hi < 0;
  const resolved = excludesZero && mw.p < pLimit;
  return {
    nA: mw.nA, nB: mw.nB, medianA: r1(median(a)), medianB: r1(median(b)), diffMedian: r1(ci.diff), ciLo: r1(ci.lo), ciHi: r1(ci.hi), ciLevel: ci.level,
    hodgesLehmann: r1(hodgesLehmann(a, b)), mannWhitneyZ: r3(mw.z), pValue: mw.p < 1e-4 ? Number(mw.p.toExponential(2)) : r3(mw.p),
    resolved, direction: !resolved ? "not resolved" : ci.diff > 0 ? "b slower" : "b faster",
    reason: resolved ? null : !excludesZero ? "the bootstrap interval of the median difference contains 0" : `Mann-Whitney p ${mw.p.toFixed(3)} >= ${pLimit}`,
  };
}

/** True when every non-zero difference has the same sign (consistency across repeated blocks). Empty or all-zero is false. */
export function signsAgree(diffs) {
  const d = diffs.filter((x) => Number.isFinite(x) && x !== 0);
  return d.length > 0 && d.length === diffs.length && (d.every((x) => x > 0) || d.every((x) => x < 0));
}

/**
 * The comparison table of the Lab UI shows one scalar per metric and variant, so nested measurements are flattened to
 * `name.field` keys (objects) or a comma list (arrays of scalars); null stays null ("not measured"). Pure; tested.
 */
export function flattenMetrics(obj, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v === null || v === undefined) out[key] = null;
    else if (Array.isArray(v)) out[key] = v.map((x) => (x === null || x === undefined ? "n/a" : String(x))).join(", ");
    else if (typeof v === "object") Object.assign(out, flattenMetrics(v, key));
    else out[key] = v;
  }
  return out;
}
