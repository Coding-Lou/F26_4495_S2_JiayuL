import sourcesJson from "../generated/sources.json"
import metaJson from "../generated/meta.json"

export interface SourceExcerpt {
  id: string
  path: string
  title: string
  symbol: string | null
  lang: string
  startLine: number
  endLine: number
  code: string
  fileSha256: string
  excerptSha256: string
}

export interface TestEntry {
  id: string
  module: string
  className: string
  package: string
  method: string
  displayName: string | null
  classDisplayName: string | null
  path: string
  startLine: number
  endLine: number
  lang: string
  tags: string[]
  code: string
}

export interface Invariant { id: string; name: string; expected: string; observed: string; result: string; source?: string }

export interface RunRecord {
  runId: string
  dir: string
  kind: string
  scenario: { id: string; key: string; title: string }
  status: string
  verdict: string
  blocked: unknown
  startedAt: string
  durationMs: number
  git: { commit: string; branch: string; dirty: boolean } | null
  environmentNote: string | null
  config: Record<string, unknown> | null
  http: Record<string, unknown> | null
  latency: Record<string, unknown> | null
  kpis: Record<string, unknown> | null
  invariants: Invariant[]
  summary: unknown
  limitations: unknown
  measurementGaps: unknown
  recovery: unknown
  observations: unknown
  comparison: unknown
  expectedVsObserved: unknown
  faultInjection: unknown
  latencyMs: unknown
  notes: unknown
  series: unknown
  timeline: unknown
  error: unknown
}

export interface DashboardPanel { title: string; type: string; row: string | null; description: string | null; unit: string | null; targets: { expr: string; legend: string | null }[] }
export interface DashboardRecord { file: string; id: string; title: string; uid: string; description: string | null; panels: DashboardPanel[] }

export interface Meta {
  commit: string
  shortCommit: string
  branch: string
  dirty: boolean
  generatedAt: string
  counts: { refs: number; refProblems: number; tests: number; runs: number; dashboards: number; panels: number }
}

export const meta = metaJson as Meta
export const sources = (sourcesJson as unknown as { refs: Record<string, SourceExcerpt>; problems: { id: string; error: string }[] }).refs
export const sourceProblems = (sourcesJson as unknown as { problems: { id: string; file: string; error: string }[] }).problems

let testsCache: Promise<TestEntry[]> | null = null
export function loadTests(): Promise<TestEntry[]> {
  testsCache ||= import("../generated/tests.json").then((m) => (m.default as unknown as { tests: TestEntry[] }).tests)
  return testsCache
}

let runsCache: Promise<RunRecord[]> | null = null
export function loadRuns(): Promise<RunRecord[]> {
  runsCache ||= import("../generated/experiments.json").then((m) => (m.default as unknown as { runs: RunRecord[] }).runs)
  return runsCache
}

let dashCache: Promise<DashboardRecord[]> | null = null
export function loadDashboards(): Promise<DashboardRecord[]> {
  dashCache ||= import("../generated/dashboards.json").then((m) => (m.default as unknown as { dashboards: DashboardRecord[] }).dashboards)
  return dashCache
}

/** Final recorded run per scenario id (latest by runId timestamp). */
export function latestByScenario(runs: RunRecord[]): Map<string, RunRecord> {
  const m = new Map<string, RunRecord>()
  for (const r of [...runs].sort((a, b) => a.runId.localeCompare(b.runId))) m.set(r.scenario.id, r)
  return m
}
