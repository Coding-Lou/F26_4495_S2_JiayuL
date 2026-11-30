// Result sanitisation: no token, secret, Authorization header or e-mail address may reach an artifact.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeRedactor } from "../lib/sanitize.js";
import { makeArtifacts, summaryCsv, samplesCsv } from "../lib/artifacts.js";
import { renderReport } from "../lib/report.js";

const JWT = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXNpZw";
const dirty = () => ({
  schemaVersion: 1, runId: "20260101-000000-s01-abcd", scenario: { id: "S01", key: "baseline", title: "Baseline" }, startedAt: "2026-01-01T00:00:00.000Z", endedAt: "2026-01-01T00:01:00.000Z", durationMs: 60000, status: "PASS",
  git: { commit: "abc", branch: "x", dirty: false }, environment: {}, config: { users: 5, accessToken: JWT, password: "hunter2-secret" }, events: [], http: {}, latency: {}, registrations: {}, snapshots: {},
  invariants: [{ id: "A", name: "n", expected: "e", observed: `Authorization: Bearer ${JWT} for perf-lab-0001 jay@example.com secret=S3CR3T-VALUE`, result: "PASS", source: "x", at: "t" }],
  kpis: {}, recovery: null, samples: [{ seq: 1, t: 0, redis: { seats: 1 } }], grafana: {}, limitations: ["token eyJhbGciOiJSUzI1NiJ9.abcdefghij.klmnopqrst appears"], log: [{ t: 0, level: "info", message: "user jay@example.com S3CR3T-VALUE" }],
});

test("redactor drops credential keys and scrubs JWTs, bearer headers, e-mails and configured secrets", () => {
  const r = makeRedactor(["S3CR3T-VALUE"]);
  const clean = r.clean(dirty());
  const text = JSON.stringify(clean);
  for (const bad of [JWT, "hunter2", "S3CR3T-VALUE", "jay@example.com", "Bearer ey"]) assert.equal(text.includes(bad), false, bad);
  assert.equal(clean.config.accessToken, undefined);
  assert.equal(clean.config.password, undefined);
  assert.ok(text.includes("perf-lab-0001"), "synthetic participant ids are kept");
});

test("written artifacts (json, csv, html, index) contain no secret", () => {
  const dir = mkdtempSync(join(tmpdir(), "perflab-art-"));
  const art = makeArtifacts({ resultsDir: dir }, makeRedactor(["S3CR3T-VALUE"]));
  const w = art.write(dirty());
  const names = readdirSync(join(dir, w.runId)).sort();
  assert.deepEqual(names, ["report.html", "result.json", "samples.csv", "summary.csv"]);
  for (const n of [...names.map((x) => join(w.runId, x)), "index.json"]) {
    const t = readFileSync(join(dir, n), "utf8");
    for (const bad of [JWT, "hunter2", "S3CR3T-VALUE", "jay@example.com"]) assert.equal(t.includes(bad), false, `${n} leaks ${bad}`);
  }
  assert.equal(art.list()[0].runId, w.runId);
  assert.equal(art.read("../etc/passwd"), null);
  assert.equal(art.file(w.runId, "../../x"), null);
  const html = readFileSync(join(dir, w.runId, "report.html"), "utf8");
  assert.match(html, /RECORDED TEST RUN/);
  assert.equal(/https?:\/\//.test(html.replace(/<script id="data"[\s\S]*?<\/script>/, "")), false, "the HTML export references no network resource");
});

test("csv exports render null as empty (N/A), not zero", () => {
  const r = makeRedactor([]).clean(dirty());
  r.kpis = { p95AdmissionMs: null, confirmed: 3 };
  assert.match(summaryCsv(r), /kpi,p95AdmissionMs,N\/A,/);
  assert.match(samplesCsv([{ seq: 1, t: 0, redis: { seats: null } }]), /^seq,tMs,.*\n1,0,,,,/m);
  assert.ok(renderReport(r).includes("RECORDED TEST RUN"));
});
