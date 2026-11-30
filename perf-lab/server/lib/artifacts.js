// Run artifacts: perf-lab/results/<runId>/{result.json,summary.csv,samples.csv,report.html} and results/index.json.
// Everything is sanitised first; a run directory is written once at the end of a run.
import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import { renderReport } from "./report.js";

export const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const csvCell = (v) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const row = (cells) => cells.map(csvCell).join(",");

export function summaryCsv(r) {
  const lines = [row(["section", "name", "value", "detail"])];
  lines.push(row(["run", "runId", r.runId, ""]), row(["run", "scenario", `${r.scenario.id} ${r.scenario.title}`, ""]), row(["run", "status", r.status, ""]),
    row(["run", "startedAt", r.startedAt, ""]), row(["run", "durationMs", r.durationMs, ""]), row(["run", "gitCommit", r.git?.commit ?? "", r.git?.dirty ? "dirty" : ""]));
  for (const [k, v] of Object.entries(r.kpis ?? {})) lines.push(row(["kpi", k, v === null ? "N/A" : v, ""]));
  for (const [k, v] of Object.entries(r.http?.byStatus ?? {})) lines.push(row(["http.byStatus", k, v, ""]));
  for (const [k, v] of Object.entries(r.http?.businessRejections ?? {})) lines.push(row(["http.businessRejection", k, v, ""]));
  for (const i of r.invariants ?? []) lines.push(row(["invariant", i.id, i.result, `${i.expected} | ${i.observed} | ${i.source}`]));
  return lines.join("\n") + "\n";
}

export function samplesCsv(samples) {
  const head = ["seq", "tMs", "httpTotal", "httpErrors", "seats", "admitted", "streamLen", "streamPending", "streamLag", "dlqLen", "pgConfirmed", "pgFailed", "pgActive", "admissionP50Ms", "admissionP95Ms", "admissionP99Ms"];
  const lines = [row(head)];
  for (const s of samples ?? []) {
    lines.push(row([s.seq, s.t, s.http?.total, s.http?.errors, s.redis?.seats, s.redis?.admitted, s.redis?.streamLen, s.redis?.streamPending, s.redis?.streamLag, s.redis?.dlqLen,
      s.pg?.confirmed, s.pg?.failed, s.pg?.active, s.latencyWindow?.admissionP50Ms, s.latencyWindow?.admissionP95Ms, s.latencyWindow?.admissionP99Ms]));
  }
  return lines.join("\n") + "\n";
}

export function indexEntry(r) {
  return { runId: r.runId, scenario: r.scenario.id, title: r.scenario.title, startedAt: r.startedAt, status: r.status, gitCommit: r.git?.commit ?? null, summary: r.summary ?? null };
}

export function makeArtifacts(cfg, redactor) {
  const dir = (id) => join(cfg.resultsDir, id);
  const indexPath = join(cfg.resultsDir, "index.json");

  function readIndex() {
    try { const j = JSON.parse(readFileSync(indexPath, "utf8")); return Array.isArray(j) ? j : []; } catch { return []; }
  }

  function write(result) {
    const clean = redactor.clean(result);
    mkdirSync(dir(clean.runId), { recursive: true });
    writeFileSync(join(dir(clean.runId), "result.json"), JSON.stringify(clean, null, 2));
    writeFileSync(join(dir(clean.runId), "summary.csv"), summaryCsv(clean));
    writeFileSync(join(dir(clean.runId), "samples.csv"), samplesCsv(clean.samples));
    writeFileSync(join(dir(clean.runId), "report.html"), renderReport(clean));
    const idx = readIndex().filter((e) => e.runId !== clean.runId);
    idx.unshift(indexEntry(clean));
    idx.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
    const tmp = indexPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(idx, null, 2));
    renameSync(tmp, indexPath);
    return clean;
  }

  function read(id) {
    if (!RUN_ID_RE.test(id)) return null;
    try { return JSON.parse(readFileSync(join(dir(id), "result.json"), "utf8")); } catch { return null; }
  }

  function file(id, name) {
    if (!RUN_ID_RE.test(id) || !["result.json", "summary.csv", "samples.csv", "report.html"].includes(name)) return null;
    const p = join(dir(id), name);
    return existsSync(p) ? readFileSync(p) : null;
  }

  function list() {
    const idx = readIndex();
    if (idx.length) return idx;
    // Rebuild from disk if index.json is missing.
    try {
      return readdirSync(cfg.resultsDir, { withFileTypes: true }).filter((d) => d.isDirectory() && RUN_ID_RE.test(d.name)).map((d) => read(d.name)).filter(Boolean).map(indexEntry);
    } catch { return []; }
  }

  return { write, read, file, list };
}
