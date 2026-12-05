import { lessons, questions, glossary, walkthroughs, cases, exercises, resumeClaims, coach, flashcards, diagrams, modules } from "../content/registry"
import { simulations } from "../sims/registry"
import { sources } from "./data"
import type { L } from "../content/schema"

export interface SearchHit { kind: string; title: string; sub?: string; to: string; score: number }
interface Doc { kind: string; title: L | string; text: string; to: string; sub?: string }

let docs: Doc[] | null = null
const flat = (v: L | string | undefined) => (v ? (typeof v === "string" ? v : `${v.en} ${v.zh}`) : "")

function build(): Doc[] {
  const d: Doc[] = []
  for (const m of modules) d.push({ kind: "module", title: m.title, text: flat(m.title) + flat(m.summary), to: `/module/${m.id}` })
  for (const l of lessons) d.push({ kind: "lesson", title: l.title, text: flat(l.title) + flat(l.businessProblem).slice(0, 400) + (l.summary.keyPoints.map(flat).join(" ")), to: `/lesson/${l.id}`, sub: l.moduleId })
  for (const q of questions) d.push({ kind: "question", title: q.prompt, text: flat(q.prompt), to: `/questions?q=${encodeURIComponent(q.id)}`, sub: q.category })
  for (const g of glossary) d.push({ kind: "term", title: `${g.en} · ${g.zh}`, text: `${g.en} ${g.zh} ${flat(g.definition)}`, to: `/glossary?t=${encodeURIComponent(g.id)}` })
  for (const w of walkthroughs) d.push({ kind: "test", title: w.testId, text: `${w.testId} ${flat(w.guarantee)}`, to: `/tests?w=${encodeURIComponent(w.id)}` })
  for (const c of cases) d.push({ kind: "case", title: c.title, text: flat(c.title) + flat(c.context), to: `/production?case=${encodeURIComponent(c.id)}` })
  for (const e of exercises) d.push({ kind: "exercise", title: e.title, text: flat(e.title) + flat(e.requirements), to: `/exercises?ex=${encodeURIComponent(e.id)}` })
  for (const r of resumeClaims) d.push({ kind: "resume", title: r.label, text: r.label + " " + r.text + r.subclaims.map((s) => s.keyword).join(" "), to: `/resume?claim=${encodeURIComponent(r.id)}` })
  for (const c of coach) d.push({ kind: "coach", title: c.title, text: flat(c.title) + c.question, to: `/coach?t=${encodeURIComponent(c.id)}` })
  for (const f of flashcards) d.push({ kind: "card", title: f.front, text: flat(f.front) + flat(f.back), to: `/flashcards?card=${encodeURIComponent(f.id)}` })
  for (const g of diagrams) d.push({ kind: "diagram", title: g.title, text: flat(g.title) + flat(g.description) + g.nodes.map((n) => n.label).join(" "), to: `/architecture?d=${encodeURIComponent(g.id)}` })
  for (const s of simulations) d.push({ kind: "playground", title: s.title, text: flat(s.title) + flat(s.description), to: `/playground/${s.category}?sim=${s.id}` })
  for (const r of Object.values(sources)) d.push({ kind: "source", title: r.symbol ?? r.title, text: `${r.symbol ?? ""} ${r.title} ${r.path}`, to: `/source?ref=${encodeURIComponent(r.id)}`, sub: r.path.split("/").pop() })
  return d
}

export function search(query: string, pick: (v: L) => string, limit = 30): SearchHit[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  docs ||= build()
  const terms = q.split(/\s+/).filter(Boolean)
  const hits: SearchHit[] = []
  for (const doc of docs) {
    const hay = doc.text.toLowerCase()
    const title = (typeof doc.title === "string" ? doc.title : `${doc.title.en} ${doc.title.zh}`).toLowerCase()
    let score = 0
    for (const t of terms) {
      if (title.includes(t)) score += 5
      else if (hay.includes(t)) score += 1
      else { score = -1; break }
    }
    if (score > 0) hits.push({ kind: doc.kind, title: typeof doc.title === "string" ? doc.title : pick(doc.title), sub: doc.sub, to: doc.to, score: score + (doc.kind === "lesson" ? 2 : 0) })
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}
