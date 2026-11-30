// The load generator against a local loopback HTTP server (a test double of the transport only; no
// experiment data): classification, synchronised burst bookkeeping and keep-alive reuse.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { makeClient, HttpStats, burst, classify, runPool } from "../lib/load.js";

function server(handler) {
  const s = http.createServer(handler);
  return new Promise((resolve) => s.listen(0, "127.0.0.1", () => resolve({ s, base: `http://127.0.0.1:${s.address().port}` })));
}

test("classification of responses", () => {
  assert.equal(classify({ status: 202 }), "accepted");
  assert.equal(classify({ status: 200 }), "accepted");
  assert.equal(classify({ status: 409 }), "rejection");
  assert.equal(classify({ status: 503 }), "infra");
  assert.equal(classify({ status: 0, error: "timeout" }), "infra");
  assert.equal(classify({ status: 401 }), "unexpected");
});

test("burst: every request is answered, business 409s are not infrastructure errors, concurrency is observed", async () => {
  let inflight = 0, peak = 0, n = 0;
  const { s, base } = await server((req, res) => {
    inflight++; peak = Math.max(peak, inflight); const i = n++;
    setTimeout(() => {
      inflight--;
      if (i % 4 === 0) { res.writeHead(409, { "content-type": "application/json" }); res.end(JSON.stringify({ code: "FULL" })); }
      else if (i % 7 === 0) { res.writeHead(503); res.end("{}"); }
      else { res.writeHead(202, { "content-type": "application/json" }); res.end(JSON.stringify({ status: "QUEUED" })); }
    }, 30);
  });
  const client = makeClient(base, { maxSockets: 100 });
  const stats = new HttpStats();
  const out = await burst(stats, client, Array.from({ length: 60 }, () => ({ method: "POST", path: "/x", token: "t" })));
  s.close(); client.destroy();
  assert.equal(out.results.length, 60);
  assert.equal(stats.total, 60);
  const sum = stats.summary();
  assert.equal(sum.businessRejections.FULL, 15);
  assert.ok(sum.infrastructureErrors > 0 && sum.infrastructureErrors < 15);
  assert.ok(sum.observedConcurrency.peakInFlight >= 30, `peak ${sum.observedConcurrency.peakInFlight}`);
  assert.ok(peak >= 30, `server saw ${peak} in flight`);
  assert.ok(out.spreadMs !== null && out.spreadMs < 1000);
  assert.ok(stats.admission().p95 >= 25);
});

test("timeouts and refused connections are infrastructure errors with null latency (never 0)", async () => {
  const { s, base } = await server(() => { /* never answer */ });
  const client = makeClient(base);
  const r = await client.call("GET", "/", { timeoutMs: 150 });
  assert.equal(r.error, "timeout");
  assert.equal(classify(r), "infra");
  s.closeAllConnections(); s.close(); client.destroy();
  const dead = makeClient("http://127.0.0.1:1");
  const d = await dead.call("GET", "/", { timeoutMs: 500 });
  assert.ok(d.error);
  assert.equal(classify(d), "infra");
  const st = new HttpStats(); st.begin(); st.end(d);
  assert.equal(st.admission(), null);
});

test("runPool honours its concurrency limit", async () => {
  let cur = 0, max = 0;
  await runPool(Array.from({ length: 20 }, (_, i) => i), 4, async () => { cur++; max = Math.max(max, cur); await new Promise((r) => setTimeout(r, 5)); cur--; });
  assert.equal(max, 4);
});
