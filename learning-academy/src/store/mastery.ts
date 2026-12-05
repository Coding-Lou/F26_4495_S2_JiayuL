import type { Goal, Lesson, Question } from "../content/schema"
import { lessons, modules, questionById, lessonById } from "../content/registry"
import type { Progress } from "./progress"

/**
 * Personal readiness rubric (documented on the Assessment page). It measures what YOU have
 * demonstrated in this academy; it does not predict hiring outcomes.
 *
 * Per lesson, six levels:
 *   viewed       opened the lesson
 *   understood   you marked "I understand this" after the active-recall step
 *   quizPassed   latest attempt correct on >= 80% of the lesson's objective quiz questions
 *   implemented  you marked the exercise as independently implemented (auto-true if the lesson has none)
 *   english      you marked "I can explain this in English" after the spoken-answer step
 *   mastered     all of the above
 */
export interface LessonStatus {
  viewed: boolean
  understood: boolean
  quizPassed: boolean
  implemented: boolean
  english: boolean
  mastered: boolean
  /** 0..1 weighted score */
  score: number
}

export const isObjective = (q: Question) => q.format !== "open"

export function quizScore(lesson: Lesson, p: Progress): { answered: number; correct: number; total: number } {
  const qs = lesson.quizIds.map((id) => questionById.get(id)).filter((q): q is Question => !!q && isObjective(q))
  let answered = 0, correct = 0
  for (const q of qs) {
    const r = p.quiz[q.id]
    if (r) { answered++; if (r.lastCorrect) correct++ }
  }
  return { answered, correct, total: qs.length }
}

export function lessonStatus(lesson: Lesson, p: Progress): LessonStatus {
  const lp = p.lessons[lesson.id] ?? {}
  const qs = quizScore(lesson, p)
  const quizPassed = qs.total === 0 ? !!lp.understood : qs.correct / qs.total >= 0.8
  const implemented = lesson.exerciseId ? !!lp.implemented || !!p.exercises[lesson.exerciseId]?.done : true
  const viewed = !!lp.viewedAt
  const understood = !!lp.understood
  const english = !!lp.english
  const mastered = viewed && understood && quizPassed && implemented && english
  const score = (Number(viewed) * 0.1 + Number(understood) * 0.2 + Number(quizPassed) * 0.3 + Number(implemented) * 0.2 + Number(english) * 0.2)
  return { viewed, understood, quizPassed, implemented, english, mastered, score }
}

export function moduleMastery(moduleId: string, p: Progress): { score: number; mastered: number; total: number } {
  const ls = lessons.filter((l) => l.moduleId === moduleId)
  if (!ls.length) return { score: 0, mastered: 0, total: 0 }
  const st = ls.map((l) => lessonStatus(l, p))
  return { score: st.reduce((s, x) => s + x.score, 0) / ls.length, mastered: st.filter((x) => x.mastered).length, total: ls.length }
}

export function overall(p: Progress): number {
  if (!lessons.length) return 0
  return lessons.reduce((s, l) => s + lessonStatus(l, p).score, 0) / lessons.length
}

function priorityOf(l: Lesson, goal: Goal): number {
  const m = modules.find((x) => x.id === l.moduleId)
  const base = m?.priority[goal] ?? 3
  return base - (l.goals.includes(goal) ? 0.5 : 0)
}

/** Next lessons: not mastered, prerequisites at least understood, ordered by goal priority then curriculum order. */
export function recommend(p: Progress, count = 3): Lesson[] {
  const done = (id: string) => {
    const l = lessonById.get(id)
    return !l || lessonStatus(l, p).understood
  }
  const candidates = lessons.filter((l) => !lessonStatus(l, p).mastered)
  const ready = candidates.filter((l) => l.prereqs.every(done))
  const pool = ready.length ? ready : candidates
  return [...pool]
    .map((l, i) => ({ l, i, pr: priorityOf(l, p.goal), started: p.lessons[l.id]?.viewedAt ? -0.25 : 0 }))
    .sort((a, b) => a.pr + a.started - (b.pr + b.started) || a.i - b.i)
    .slice(0, count)
    .map((x) => x.l)
}

export function currentStage(p: Progress): { moduleId: string | null } {
  const next = recommend(p, 1)[0]
  return { moduleId: next?.moduleId ?? null }
}

/** Minutes of not-yet-mastered lessons (remaining work weighted by what is left). */
export function remainingMinutes(p: Progress, goal?: Goal): number {
  return lessons
    .filter((l) => !goal || (modules.find((m) => m.id === l.moduleId)?.priority[goal] ?? 3) <= 2)
    .reduce((s, l) => s + l.estMinutes * (1 - lessonStatus(l, p).score), 0)
}

export interface Gap { lessonId?: string; category?: string; reason: "wrong-answers" | "low-accuracy" | "not-understood"; detail: string }

export function knowledgeGaps(p: Progress): Gap[] {
  const gaps: Gap[] = []
  const byCat: Record<string, { a: number; c: number }> = {}
  for (const [qid, r] of Object.entries(p.quiz)) {
    const q = questionById.get(qid)
    if (!q) continue
    const c = (byCat[q.category] ||= { a: 0, c: 0 })
    c.a += 1
    c.c += r.lastCorrect ? 1 : 0
  }
  for (const [cat, v] of Object.entries(byCat)) {
    if (v.a >= 2 && v.c / v.a < 0.6) gaps.push({ category: cat, reason: "low-accuracy", detail: `${v.c}/${v.a}` })
  }
  for (const l of lessons) {
    const s = lessonStatus(l, p)
    const qs = quizScore(l, p)
    if (qs.answered > 0 && !s.quizPassed) gaps.push({ lessonId: l.id, reason: "wrong-answers", detail: `${qs.correct}/${qs.total}` })
    else if (s.viewed && !s.understood && p.lessons[l.id]?.lastAt && Date.now() - (p.lessons[l.id]!.lastAt ?? 0) > 86_400_000) gaps.push({ lessonId: l.id, reason: "not-understood", detail: "" })
  }
  return gaps
}

export function wrongQuestionIds(p: Progress): string[] {
  return Object.entries(p.quiz).filter(([, r]) => !r.lastCorrect).sort((a, b) => b[1].wrong - a[1].wrong).map(([id]) => id)
}
