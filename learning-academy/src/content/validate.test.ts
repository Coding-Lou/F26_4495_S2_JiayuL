/**
 * Content validation. Run: npm run validate
 * Scope to your own bundle files while others are still writing:
 *   VALIDATE_ONLY=m05,m06 npm run validate      (substring match on bundle path / ref file)
 */
import { describe, expect, it } from "vitest"
import type { ContentBundle, Question } from "./schema"
import sourcesJson from "../generated/sources.json"
import testsJson from "../generated/tests.json"
import experimentsJson from "../generated/experiments.json"
import dashboardsJson from "../generated/dashboards.json"
import { ui } from "../i18n/ui"
import { simulations } from "../sims/registry"
import { defaults } from "../sims/types"
import { flows } from "./flows"

const files = import.meta.glob<{ default: ContentBundle }>("./bundles/*.ts", { eager: true })
const ONLY = (process.env.VALIDATE_ONLY || "").split(",").map((s) => s.trim()).filter(Boolean)
const inScope = (origin: string) => !ONLY.length || ONLY.some((o) => origin.includes(o))

const refs = (sourcesJson as unknown as { refs: Record<string, unknown>; problems: { id: string; file: string; error: string }[] })
const testIds = new Set<string>()
for (const t of (testsJson as unknown as { tests: { id: string; className: string; method: string }[] }).tests) testIds.add(t.id)
const scenarioIds = new Set((experimentsJson as unknown as { runs: { scenario: { id: string } }[] }).runs.map((r) => r.scenario.id))
const dashboards = new Map((dashboardsJson as unknown as { dashboards: { id: string; panels: { title: string }[] }[] }).dashboards.map((d) => [d.id, new Set(d.panels.map((p) => p.title))]))

type Item = Record<string, unknown> & { id?: string }
interface Entry { kind: keyof ContentBundle; item: Item; origin: string }

const entries: Entry[] = []
for (const [path, mod] of Object.entries(files)) {
  const b = mod.default ?? {}
  for (const [kind, list] of Object.entries(b)) {
    if (!Array.isArray(list)) continue
    for (const item of list) entries.push({ kind: kind as keyof ContentBundle, item: item as Item, origin: path })
  }
}
const all = (kind: keyof ContentBundle) => entries.filter((e) => e.kind === kind)
const ids = (kind: keyof ContentBundle) => new Set(all(kind).map((e) => String(e.item.id)))

const lessonIds = ids("lessons")
const moduleIds = ids("modules")
const questionIds = ids("questions")
const exerciseIds = ids("exercises")
const walkIds = ids("walkthroughs")
const simIds = new Set(simulations.map((s) => s.id))
const glossaryIds = ids("glossary")

const errors: string[] = []
const err = (origin: string, msg: string) => { if (inScope(origin)) errors.push(`${origin.replace("./bundles/", "")}: ${msg}`) }

// ---------- localized text everywhere
function walkL(v: unknown, path: string, origin: string) {
  if (Array.isArray(v)) return v.forEach((x, i) => walkL(x, `${path}[${i}]`, origin))
  if (!v || typeof v !== "object") return
  const o = v as Record<string, unknown>
  const hasEn = "en" in o, hasZh = "zh" in o
  const keys = Object.keys(o)
  const isL = (hasEn || hasZh) && keys.every((k) => k === "en" || k === "zh")
  if (isL) {
    if (typeof o.en !== "string" || !o.en.trim()) err(origin, `${path}: missing English text`)
    if (typeof o.zh !== "string" || !o.zh.trim()) err(origin, `${path}: missing Chinese text`)
    if (typeof o.zh === "string" && !/[一-鿿]/.test(o.zh) && o.zh !== o.en && /[A-Za-z]{2,} [a-z]{2,} [a-z]{2,} [a-z]{2,}/.test(o.zh)) err(origin, `${path}: zh text looks untranslated (English sentence, no Chinese)`)
    return
  }
  for (const [k, x] of Object.entries(o)) walkL(x, `${path}.${k}`, origin)
}
for (const e of entries) walkL(e.item, `${e.kind}:${e.item.id ?? (e.item as { dashboard?: string }).dashboard}`, e.origin)

// ---------- unique ids
for (const kind of ["modules", "lessons", "questions", "flashcards", "exercises", "glossary", "walkthroughs", "experimentNotes", "troubleshoot", "resumeClaims", "cases", "mockSets", "incidents", "coach", "diagrams", "plans"] as const) {
  const seen = new Map<string, string>()
  for (const e of all(kind)) {
    const id = String(e.item.id)
    if (!e.item.id) err(e.origin, `${kind} item without id`)
    if (seen.has(id)) err(e.origin, `duplicate ${kind} id "${id}" (also in ${seen.get(id)})`)
    seen.set(id, e.origin)
  }
}

const checkRefs = (origin: string, where: string, list: unknown) => {
  for (const r of (list as string[] | undefined) ?? []) if (!refs.refs[r]) err(origin, `${where}: unknown source ref "${r}"`)
}
const checkTests = (origin: string, where: string, list: unknown) => {
  for (const t of (list as string[] | undefined) ?? []) if (!testIds.has(t)) err(origin, `${where}: unknown test id "${t}"`)
}
const checkLessons = (origin: string, where: string, list: unknown) => {
  for (const l of (list as string[] | undefined) ?? []) if (!lessonIds.has(l)) err(origin, `${where}: unknown lesson "${l}"`)
}
const checkQuestions = (origin: string, where: string, list: unknown) => {
  for (const q of (list as string[] | undefined) ?? []) if (!questionIds.has(q)) err(origin, `${where}: unknown question "${q}"`)
}
const checkExperiments = (origin: string, where: string, list: unknown) => {
  for (const x of (list as string[] | undefined) ?? []) if (!scenarioIds.has(x)) err(origin, `${where}: unknown experiment "${x}"`)
}

// ---------- lessons
for (const { item: l, origin } of all("lessons")) {
  const w = `lesson ${l.id}`
  if (!moduleIds.has(String(l.moduleId))) err(origin, `${w}: unknown module ${l.moduleId}`)
  checkLessons(origin, `${w}.prereqs`, l.prereqs)
  checkQuestions(origin, `${w}.quizIds`, l.quizIds)
  checkQuestions(origin, `${w}.interviewIds`, l.interviewIds)
  if (l.exerciseId && !exerciseIds.has(String(l.exerciseId))) err(origin, `${w}: unknown exercise ${l.exerciseId}`)
  for (const t of (l.testWalkthroughIds as string[] | undefined) ?? []) if (!walkIds.has(t) && !testIds.has(t)) err(origin, `${w}: unknown walkthrough/test "${t}"`)
  for (const p of (l.playgrounds as string[] | undefined) ?? []) if (!simIds.has(p)) err(origin, `${w}: unknown playground "${p}"`)
  if (l.failure && (l.failure as { playgroundId?: string }).playgroundId && !simIds.has(String((l.failure as { playgroundId?: string }).playgroundId))) err(origin, `${w}: unknown failure playground`)
  for (const g of (l.glossary as string[] | undefined) ?? []) if (!glossaryIds.has(g)) err(origin, `${w}: unknown glossary term "${g}"`)
  checkExperiments(origin, `${w}.experiments`, l.experiments)
  for (const s of (l.sourceRefs as { ref: string }[] | undefined) ?? []) if (!refs.refs[s.ref]) err(origin, `${w}: unknown source ref "${s.ref}"`)
  if (!(l.recall as unknown[])?.length) err(origin, `${w}: needs at least one recall prompt`)
  if (!(l.quizIds as unknown[])?.length) err(origin, `${w}: needs quiz questions`)
  if (l.depth === "core") {
    for (const f of ["prerequisiteKnowledge", "naive", "failure", "sourceRefs", "testWalkthroughIds", "tradeoffs", "failureScenarios", "interviewIds", "spoken"]) {
      const v = l[f]
      if (v === undefined || (Array.isArray(v) && v.length === 0)) err(origin, `${w}: core lesson missing step "${f}"`)
    }
    if ((l.quizIds as unknown[])?.length < 3) err(origin, `${w}: core lesson needs >= 3 quiz questions`)
  }
}

// ---------- questions
const ONE_CORRECT = new Set(["single", "predict", "findbug", "race", "txboundary", "recovery", "decision", "grafana", "truefalse"])
for (const { item, origin } of all("questions")) {
  const q = item as unknown as Question
  const w = `question ${q.id}`
  if (q.format === "open" || q.format === "testdesign") {
    if (!q.rubric || q.rubric.length < 2) err(origin, `${w}: open question needs rubric (>= 2 points)`)
    if (!q.modelAnswer) err(origin, `${w}: open question needs modelAnswer`)
  } else if (q.format === "order") {
    if (!q.orderItems || q.orderItems.length < 3) err(origin, `${w}: order question needs >= 3 items`)
  } else if (q.format === "complete") {
    if (!q.accepted?.length) err(origin, `${w}: complete question needs accepted answers`)
  } else {
    const opts = q.options ?? []
    const correct = opts.filter((o) => o.correct).length
    if (opts.length < 2) err(origin, `${w}: needs >= 2 options`)
    if (ONE_CORRECT.has(q.format) && correct !== 1) err(origin, `${w}: format ${q.format} needs exactly one correct option (has ${correct})`)
    if (q.format === "multi" && correct < 1) err(origin, `${w}: multi needs >= 1 correct option`)
    if (q.format === "truefalse" && opts.length !== 2) err(origin, `${w}: truefalse needs exactly 2 options`)
    const oid = new Set<string>()
    for (const o of opts) { if (oid.has(o.id)) err(origin, `${w}: duplicate option id ${o.id}`); oid.add(o.id) }
  }
  if (!q.hints?.length) err(origin, `${w}: needs at least one hint`)
  if (q.lessonId && !lessonIds.has(q.lessonId)) err(origin, `${w}: unknown lesson ${q.lessonId}`)
  checkRefs(origin, w, q.refs)
  checkTests(origin, w, q.testIds)
}

// ---------- other kinds
for (const { item, origin } of all("flashcards")) { if (item.ref) checkRefs(origin, `flashcard ${item.id}`, [item.ref]) }
for (const { item, origin } of all("exercises")) { checkTests(origin, `exercise ${item.id}`, item.relatedTests); if (item.lessonId) checkLessons(origin, `exercise ${item.id}`, [item.lessonId]) }
for (const { item, origin } of all("glossary")) checkLessons(origin, `glossary ${item.id}`, item.lessonIds)
for (const { item, origin } of all("walkthroughs")) {
  checkTests(origin, `walkthrough ${item.id}`, [item.testId])
  checkRefs(origin, `walkthrough ${item.id}`, item.productionRefs)
  checkLessons(origin, `walkthrough ${item.id}`, item.prereqLessons)
  if (!(item.steps as unknown[])?.length) err(origin, `walkthrough ${item.id}: needs steps`)
}
for (const { item, origin } of all("experimentNotes")) {
  if (!scenarioIds.has(String(item.id))) err(origin, `experiment note ${item.id}: no recorded run with this scenario id`)
  checkRefs(origin, `experiment ${item.id}`, item.refs)
  checkTests(origin, `experiment ${item.id}`, item.testIds)
  checkQuestions(origin, `experiment ${item.id}`, item.interviewIds)
  for (const d of (item.dashboards as string[] | undefined) ?? []) if (!dashboards.has(d)) err(origin, `experiment ${item.id}: unknown dashboard ${d}`)
}
for (const { item, origin } of all("dashboardNotes")) {
  const d = dashboards.get(String(item.dashboard))
  if (!d) { err(origin, `dashboard note: unknown dashboard ${item.dashboard}`); continue }
  for (const p of (item.panels as { title: string; refs?: string[]; experiments?: string[] }[]) ?? []) {
    if (!d.has(p.title)) err(origin, `dashboard ${item.dashboard}: unknown panel "${p.title}"`)
    checkRefs(origin, `dashboard panel ${p.title}`, p.refs)
    checkExperiments(origin, `dashboard panel ${p.title}`, p.experiments)
  }
}
for (const { item, origin } of all("troubleshoot")) {
  for (const s of (item.steps as { options: { correct: boolean }[] }[]) ?? []) if (s.options.filter((o) => o.correct).length !== 1) err(origin, `troubleshoot ${item.id}: each step needs exactly one correct option`)
}
for (const { item, origin } of all("resumeClaims")) {
  const w = `claim ${item.id}`
  const fu = (item.followUps as { id: string; next?: string[]; refs?: string[] }[]) ?? []
  const fids = new Set(fu.map((f) => f.id))
  if (fu.length < 15) err(origin, `${w}: needs >= 15 follow-up questions (has ${fu.length})`)
  if (!fids.has(String(item.followUpRoot))) err(origin, `${w}: followUpRoot not found`)
  for (const f of fu) { for (const n of f.next ?? []) if (!fids.has(n)) err(origin, `${w}: follow-up ${f.id} -> unknown ${n}`); checkRefs(origin, `${w}.${f.id}`, f.refs) }
  for (const s of (item.subclaims as Record<string, unknown>[]) ?? []) {
    checkRefs(origin, `${w}.${s.id}`, s.refs); checkTests(origin, `${w}.${s.id}`, s.testIds); checkExperiments(origin, `${w}.${s.id}`, s.experiments); checkLessons(origin, `${w}.${s.id}`, s.lessonIds)
  }
}
for (const { item, origin } of all("cases")) { checkRefs(origin, `case ${item.id}`, item.refs); checkTests(origin, `case ${item.id}`, item.testIds); checkExperiments(origin, `case ${item.id}`, item.experiments) }
for (const { item, origin } of all("mockSets")) checkQuestions(origin, `mock set ${item.id}`, item.questionIds)
for (const { item, origin } of all("incidents")) {
  checkRefs(origin, `incident ${item.id}`, item.refs)
  for (const s of (item.steps as { options: { correct: boolean }[] }[]) ?? []) if (s.options.filter((o) => o.correct).length !== 1) err(origin, `incident ${item.id}: each step needs exactly one correct option`)
}
for (const { item, origin } of all("coach")) checkLessons(origin, `coach ${item.id}`, item.lessonIds)
for (const { item, origin } of all("plans")) checkLessons(origin, `plan ${item.id}`, item.lessonIds)
for (const { item, origin } of all("diagrams")) {
  const w = `diagram ${item.id}`
  const nodes = new Set((item.nodes as { id: string }[]).map((n) => n.id))
  const edges = new Set((item.edges as { id: string }[]).map((e) => e.id))
  for (const e of item.edges as { id: string; from: string; to: string }[]) if (!nodes.has(e.from) || !nodes.has(e.to)) err(origin, `${w}: edge ${e.id} references a missing node`)
  for (const p of item.paths as { id: string; edgeIds: string[] }[]) for (const e of p.edgeIds) if (!edges.has(e)) err(origin, `${w}: path ${p.id} references missing edge ${e}`)
  for (const n of item.nodes as { id: string; info: { refs?: string[]; testIds?: string[]; questionIds?: string[] } }[]) {
    checkRefs(origin, `${w}.${n.id}`, n.info.refs); checkTests(origin, `${w}.${n.id}`, n.info.testIds); checkQuestions(origin, `${w}.${n.id}`, n.info.questionIds)
  }
}

describe("content", () => {
  it("source references all resolve against the repository", () => {
    const probs = refs.problems.filter((p) => inScope(p.file))
    expect(probs.map((p) => `${p.file} ${p.id}: ${p.error}`)).toEqual([])
  })
  it("bundles are complete, bilingual and cross-referenced", () => {
    expect(errors).toEqual([])
  })
  it("source explorer execution paths reference resolvable excerpts", () => {
    for (const f of flows) for (const st of f.steps) expect(refs.refs[st.ref], `${f.id} ${st.ref}`).toBeTruthy()
  })
  it("UI strings exist in both languages", () => {
    for (const [k, v] of Object.entries(ui)) {
      expect(v.en.trim(), k).not.toBe("")
      expect(v.zh.trim(), k).not.toBe("")
    }
  })
  it("simulations build bilingual frames and reference real code", () => {
    for (const sim of simulations) {
      const frames = sim.build(defaults(sim.params))
      expect(frames.length, sim.id).toBeGreaterThan(2)
      for (const f of frames) {
        expect(f.caption.en.trim(), sim.id).not.toBe("")
        expect(f.caption.zh.trim(), sim.id).not.toBe("")
      }
      for (const r of sim.refs ?? []) expect(refs.refs[r], `${sim.id} ref ${r}`).toBeTruthy()
      for (const l of sim.lessonIds ?? []) expect(lessonIds.has(l) || ONLY.length > 0, `${sim.id} lesson ${l}`).toBe(true)
    }
  })
})
