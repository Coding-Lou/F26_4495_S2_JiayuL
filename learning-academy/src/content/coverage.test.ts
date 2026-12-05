/**
 * Learning-content coverage matrix. `WRITE_COVERAGE=1 npx vitest run src/content/coverage.test.ts`
 * regenerates learning-academy/COVERAGE.md from the merged content and the generated indexes.
 */
import { describe, expect, it } from "vitest"
import { writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { modules, lessons, questions, flashcards, exercises, walkthroughs, experimentNotes, dashboardNotes, troubleshoot, resumeClaims, cases, mockSets, incidents, coach, diagrams, plans, glossary } from "./registry"
import { simulations } from "../sims/registry"
import sourcesJson from "../generated/sources.json"
import testsJson from "../generated/tests.json"
import metaJson from "../generated/meta.json"
import experimentsJson from "../generated/experiments.json"

describe("coverage matrix", () => {
  it("builds the matrix", () => {
    const refs = (sourcesJson as unknown as { refs: Record<string, { path: string }> }).refs
    const tests = (testsJson as unknown as { tests: { id: string; module: string }[] }).tests
    const runs = (experimentsJson as unknown as { runs: { scenario: { id: string }; status: string; runId: string }[] }).runs
    const usedRefs = new Set<string>()
    for (const l of lessons) l.sourceRefs?.forEach((r) => usedRefs.add(r.ref))
    const lines: string[] = []
    const m = metaJson as { shortCommit: string; branch: string; dirty: boolean; generatedAt: string }
    lines.push("# Learning-content coverage matrix", "", `Generated from the merged content bundles and the source snapshot ${m.shortCommit} (${m.branch}${m.dirty ? ", uncommitted changes" : ""}), indexed ${m.generatedAt}.`, "")
    lines.push("| Module | Lessons (core / concept) | Est. minutes | Quiz + interview questions | Source excerpts used | Test walkthrough links | Exercises | Playgrounds |", "|---|---|---|---|---|---|---|---|")
    for (const mod of modules) {
      const ls = lessons.filter((l) => l.moduleId === mod.id)
      const qs = new Set(ls.flatMap((l) => [...l.quizIds, ...(l.interviewIds ?? [])]))
      const rs = new Set(ls.flatMap((l) => (l.sourceRefs ?? []).map((r) => r.ref)))
      const ws = new Set(ls.flatMap((l) => l.testWalkthroughIds ?? []))
      const ex = ls.filter((l) => l.exerciseId).length
      const pg = new Set(ls.flatMap((l) => l.playgrounds ?? []))
      lines.push(`| ${mod.id.toUpperCase()} ${mod.title.en} | ${ls.length} (${ls.filter((l) => l.depth === "core").length} / ${ls.filter((l) => l.depth === "concept").length}) | ${ls.reduce((s, l) => s + l.estMinutes, 0)} | ${qs.size} | ${rs.size} | ${ws.size} | ${ex} | ${pg.size} |`)
    }
    lines.push("", "## Totals", "")
    const latest = new Map<string, string>()
    for (const r of [...runs].sort((a, b) => a.runId.localeCompare(b.runId))) latest.set(r.scenario.id, r.status)
    const totals: [string, number | string][] = [
      ["Modules", modules.length], ["Lessons", lessons.length], ["Core lessons (all 15 steps)", lessons.filter((l) => l.depth === "core").length],
      ["Questions in the bank", questions.length], ["Open interview questions", questions.filter((q) => q.format === "open").length],
      ["Flashcards", flashcards.length], ["Glossary terms", glossary.length], ["Coding exercises", exercises.length],
      ["Test walkthroughs", walkthroughs.length], ["Tests indexed", tests.length], ["Source references resolved", Object.keys(refs).length],
      ["Experiment notes", experimentNotes.length], ["Recorded scenarios", latest.size], ["Recorded runs", runs.length],
      ["Dashboard notes", dashboardNotes.length], ["Troubleshooting drills", troubleshoot.length], ["Resume claims", resumeClaims.length],
      ["Resume follow-up questions", resumeClaims.reduce((s, c) => s + c.followUps.length, 0)], ["Case studies", cases.length],
      ["Mock interview modes", mockSets.length], ["Incident drills", incidents.length], ["English coach topics", coach.length],
      ["Architecture diagrams", diagrams.length], ["Simulations", simulations.length], ["Learning plans", plans.length],
    ]
    lines.push("| Item | Count |", "|---|---|", ...totals.map(([k, v]) => `| ${k} | ${v} |`))
    lines.push("", "## Recorded scenario status (latest run)", "", [...latest.entries()].map(([k, v]) => `${k} ${v}`).join(" · "), "")
    const byModule: Record<string, number> = {}
    for (const t of tests) byModule[t.module] = (byModule[t.module] ?? 0) + 1
    lines.push("## Repository test inventory by module", "", "| Module | Tests |", "|---|---|", ...Object.entries(byModule).map(([k, v]) => `| ${k} | ${v} |`), "")
    const byFile: Record<string, number> = {}
    for (const r of Object.values(refs)) byFile[r.path] = (byFile[r.path] ?? 0) + 1
    lines.push("## Source files referenced (excerpt count)", "", ...Object.entries(byFile).sort().map(([k, v]) => `- \`${k}\` (${v})`), "")
    if (process.env.WRITE_COVERAGE) writeFileSync(resolve(__dirname, "../../COVERAGE.md"), lines.join("\n"))
    expect(modules.length).toBe(18)
  })
})
