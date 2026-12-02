// HTTP surface: host/origin protection, scenario catalogue, parameter bounds enforced with HTTP 400,
// no endpoint takes SQL / paths / URLs. No run is started that would touch the stack.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.js";

const PORT = 18_099;
let ctl;
test.before(async () => {
  ctl = createServer({ port: PORT, host: "127.0.0.1", resultsDir: mkdtempSync(join(tmpdir(), "perflab-res-")) });
  await new Promise((r) => ctl.server.listen(PORT, "127.0.0.1", r));
});
test.after(() => { ctl.server.closeAllConnections(); ctl.server.close(); });

const req = (method, path, { body, headers } = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: "127.0.0.1", port: PORT, method, path, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers } }, (res) => {
    let t = ""; res.on("data", (c) => { t += c; }); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch { /* not json */ } resolve({ status: res.statusCode, json: j, text: t, headers: res.headers }); });
  });
  r.on("error", reject); r.end(body ? JSON.stringify(body) : undefined);
});

test("the scenario catalogue lists S01-S08, C01-C12 and E01-E18 with bounds", async () => {
  const r = await req("GET", "/api/scenarios");
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.map((s) => s.id), ["S01", "S02", "S03", "S04", "S05", "S06", "S07", "S08", "C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08", "C09", "C10", "C11", "C12", ...Array.from({ length: 18 }, (_, i) => `E${String(i + 1).padStart(2, "0")}`)]);
  assert.ok(r.json.filter((s) => s.id.startsWith("C")).every((s) => s.group === "cache" && s.kind === "cache"));
  assert.ok(r.json.filter((s) => s.id.startsWith("E")).every((s) => s.group === "events" && s.kind === "events"));
  assert.ok(r.json.every((s) => s.params.every((p) => p.type !== "number" || (p.min !== undefined && p.max !== undefined))));
});

test("parameters outside the declared bounds and unknown scenarios are 400", async () => {
  assert.equal((await req("POST", "/api/runs", { body: { scenario: "S02", params: { users: 5000 } } })).status, 400);
  assert.equal((await req("POST", "/api/runs", { body: { scenario: "S99" } })).status, 400);
  assert.equal((await req("POST", "/api/runs", { body: { scenario: "S02", params: { users: 10, query: "select 1" } } })).status, 400);
  assert.equal((await req("POST", "/api/runs", { body: {} })).status, 400);
});

test("foreign Host and Origin headers are refused; path traversal and bad ids are refused", async () => {
  assert.equal((await req("GET", "/api/scenarios", { headers: { host: "evil.example:80" } })).status, 403);
  assert.equal((await req("POST", "/api/runs", { body: { scenario: "S01" }, headers: { origin: "http://evil.example" } })).status, 403);
  assert.equal((await req("GET", "/api/runs/..%2f..%2fetc")).status, 400);
  assert.equal((await req("GET", "/..%2f..%2fpackage.json")).status, 403);
  assert.equal((await req("GET", "/api/runs/nope-123")).status, 404);
  assert.equal((await req("GET", "/api/runs/current")).json, null);
  assert.equal((await req("GET", "/api/runs")).status, 200);
});

test("compare requires two known runs of the same scenario", async () => {
  assert.equal((await req("GET", "/api/compare?a=x1&b=y1")).status, 404);
  assert.equal((await req("GET", "/api/compare?a=../x&b=y")).status, 400);
});
