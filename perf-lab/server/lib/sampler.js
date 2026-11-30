// ~1 Hz time series of REAL reads taken while a run is RUNNING and during the VERIFYING wait:
// Redis (seats, SCARD, stream length / pending / lag / DLQ), PostgreSQL (confirmed / failed / active) and the
// generator's HTTP counters. A value that could not be read is null (shown as N/A), never 0.
import { sleep } from "./env.js";
import { digest, scrape } from "./metrics.js";

export function startSampler({ pg, redis, cfg, primaryId, http, emit, intervalMs = 1000, serverCounters = false }) {
  const t0 = Date.now();
  let stopped = false, seq = 0;
  const samples = [];
  let lastServer = null;

  async function one() {
    const t = Date.now() - t0;
    const [r, p] = await Promise.all([
      redis.sample(primaryId).catch(() => null),
      primaryId ? pg.fast(primaryId).catch(() => null) : Promise.resolve(null),
    ]);
    let httpPart = http ? http.counters() : { total: null, byStatus: null, errors: null };
    if (serverCounters) {
      // k6 owns the client side of a run; show the server's own admission counter deltas instead.
      const d = digest(await scrape(cfg));
      if (d) {
        if (!lastServer) lastServer = d;
        const by = {};
        for (const [k, v] of Object.entries(d.admissionByOutcome)) by[k] = v - (lastServer.admissionByOutcome[k] ?? 0);
        httpPart = { total: (d.admission ?? 0) - (lastServer.admission ?? 0), byStatus: by, errors: null, source: "server groupevent_admission_total (delta)" };
      }
    }
    const w = http ? http.drainWindow() : null;
    const sample = {
      seq: ++seq, t,
      http: httpPart,
      redis: {
        seats: r?.seats ?? null, admitted: r?.admitted ?? null, streamLen: r?.streamLen ?? null,
        streamPending: r?.streamPending ?? null, streamLag: r?.streamLag ?? null, dlqLen: r?.dlqLen ?? null,
      },
      pg: p ? { confirmed: p.confirmed, failed: p.failed, queued: null, active: p.active, seatsTaken: p.seatsTaken } : { confirmed: null, failed: null, queued: null, active: null, seatsTaken: null },
      latencyWindow: { admissionP50Ms: w?.p50 ?? null, admissionP95Ms: w?.p95 ?? null, admissionP99Ms: w?.p99 ?? null },
    };
    samples.push(sample);
    emit?.(sample);
  }

  const loop = (async () => {
    while (!stopped) {
      const started = Date.now();
      try { await one(); } catch { /* a failed sample is simply absent */ }
      const rest = intervalMs - (Date.now() - started);
      if (rest > 0) await sleep(rest);
    }
  })();

  return { samples, async stop() { stopped = true; await loop; return samples; } };
}
