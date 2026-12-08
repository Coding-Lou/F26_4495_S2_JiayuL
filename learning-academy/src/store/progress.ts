import { useSyncExternalStore } from "react"
import type { Goal } from "../content/schema"
import { schedule, type CardState, type Grade } from "./srs"

export const STORAGE_KEY = "bea.progress.v1"

export interface LessonProgress { viewedAt?: number; lastAt?: number; understood?: boolean; implemented?: boolean; english?: boolean }
export interface QuizRecord { attempts: number; correct: number; lastCorrect: boolean; lastAt: number; wrong: number }
export interface InterviewRecord { at: number; mode: string; questionId?: string; confidence?: number; seconds?: number; selfScore?: number }

export interface Progress {
  v: 1
  goal: Goal
  dailyHours: number
  activePlan: "A" | "B" | "C" | "D" | null
  planStart: string | null
  lessons: Record<string, LessonProgress>
  quiz: Record<string, QuizRecord>
  cards: Record<string, CardState>
  interviews: InterviewRecord[]
  exercises: Record<string, { done: boolean; at: number }>
  claims: Record<string, Record<string, boolean>>
  english: Record<string, number>
  bookmarks: string[]
  notes: Record<string, string>
  resumeBullets: { id: string; text: string }[] | null
  recent: string[]
  playgrounds: Record<string, number>
  theme: "light" | "dark" | null
}

export const emptyProgress = (): Progress => ({
  v: 1, goal: "l4", dailyHours: 2, activePlan: null, planStart: null, lessons: {}, quiz: {}, cards: {}, interviews: [],
  exercises: {}, claims: {}, english: {}, bookmarks: [], notes: {}, resumeBullets: null, recent: [], playgrounds: {}, theme: null,
})

function isObj(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x)
}

/** Accepts unknown JSON and returns a well-formed Progress, keeping only recognised fields. */
export function sanitize(raw: unknown): Progress {
  const base = emptyProgress()
  if (!isObj(raw) || raw.v !== 1) return base
  const p = { ...base }
  const goals: Goal[] = ["capstone", "intermediate", "l4", "l5", "mastery"]
  if (goals.includes(raw.goal as Goal)) p.goal = raw.goal as Goal
  if (typeof raw.dailyHours === "number" && raw.dailyHours > 0 && raw.dailyHours <= 16) p.dailyHours = raw.dailyHours
  if (["A", "B", "C", "D"].includes(raw.activePlan as string)) p.activePlan = raw.activePlan as Progress["activePlan"]
  if (typeof raw.planStart === "string") p.planStart = raw.planStart
  for (const k of ["lessons", "quiz", "cards", "exercises", "claims", "english", "notes", "playgrounds"] as const) {
    if (isObj(raw[k])) (p as unknown as Record<string, unknown>)[k] = raw[k]
  }
  if (Array.isArray(raw.interviews)) p.interviews = raw.interviews.filter(isObj).slice(-500) as unknown as InterviewRecord[]
  if (Array.isArray(raw.bookmarks)) p.bookmarks = raw.bookmarks.filter((x) => typeof x === "string")
  if (Array.isArray(raw.recent)) p.recent = raw.recent.filter((x) => typeof x === "string").slice(0, 12)
  if (Array.isArray(raw.resumeBullets)) p.resumeBullets = raw.resumeBullets.filter((x) => isObj(x) && typeof x.id === "string" && typeof x.text === "string") as Progress["resumeBullets"]
  if (raw.theme === "light" || raw.theme === "dark") p.theme = raw.theme
  return p
}

function load(): Progress {
  try {
    const s = localStorage.getItem(STORAGE_KEY)
    return s ? sanitize(JSON.parse(s)) : emptyProgress()
  } catch {
    return emptyProgress()
  }
}

let state: Progress = load()
const listeners = new Set<() => void>()
function commit(next: Progress) {
  state = next
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)) } catch { /* quota or disabled */ }
  listeners.forEach((l) => l())
}
const update = (fn: (p: Progress) => Progress) => commit(fn(state))

export function getProgress() { return state }
export function useProgress(): Progress {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb) }, () => state, () => state)
}
/** Test helper: reload from storage. */
export function __reloadProgress() { state = load(); listeners.forEach((l) => l()) }

export const actions = {
  setGoal: (goal: Goal) => update((p) => ({ ...p, goal })),
  setDailyHours: (h: number) => update((p) => ({ ...p, dailyHours: Math.min(16, Math.max(0.5, h)) })),
  setPlan: (id: Progress["activePlan"]) => update((p) => ({ ...p, activePlan: id, planStart: id ? new Date().toISOString().slice(0, 10) : null })),
  setTheme: (theme: Progress["theme"]) => update((p) => ({ ...p, theme })),
  viewLesson: (id: string) =>
    update((p) => {
      const now = Date.now()
      const lp = p.lessons[id] ?? {}
      return { ...p, lessons: { ...p.lessons, [id]: { ...lp, viewedAt: lp.viewedAt ?? now, lastAt: now } }, recent: [id, ...p.recent.filter((x) => x !== id)].slice(0, 12) }
    }),
  setLessonFlag: (id: string, flag: "understood" | "implemented" | "english", value: boolean) =>
    update((p) => ({ ...p, lessons: { ...p.lessons, [id]: { ...(p.lessons[id] ?? {}), [flag]: value } } })),
  recordAnswer: (qid: string, correct: boolean) =>
    update((p) => {
      const r = p.quiz[qid] ?? { attempts: 0, correct: 0, lastCorrect: false, lastAt: 0, wrong: 0 }
      return { ...p, quiz: { ...p.quiz, [qid]: { attempts: r.attempts + 1, correct: r.correct + (correct ? 1 : 0), lastCorrect: correct, lastAt: Date.now(), wrong: r.wrong + (correct ? 0 : 1) } } }
    }),
  gradeCard: (id: string, grade: Grade, now = Date.now()) => update((p) => ({ ...p, cards: { ...p.cards, [id]: schedule(p.cards[id], grade, now) } })),
  logInterview: (r: Omit<InterviewRecord, "at">) => update((p) => ({ ...p, interviews: [...p.interviews, { ...r, at: Date.now() }].slice(-500) })),
  setExercise: (id: string, done: boolean) => update((p) => ({ ...p, exercises: { ...p.exercises, [id]: { done, at: Date.now() } } })),
  setClaimCheck: (claimId: string, item: string, value: boolean) =>
    update((p) => ({ ...p, claims: { ...p.claims, [claimId]: { ...(p.claims[claimId] ?? {}), [item]: value } } })),
  setEnglish: (topic: string, level: number) => update((p) => ({ ...p, english: { ...p.english, [topic]: level } })),
  toggleBookmark: (key: string) => update((p) => ({ ...p, bookmarks: p.bookmarks.includes(key) ? p.bookmarks.filter((b) => b !== key) : [...p.bookmarks, key] })),
  setNote: (key: string, text: string) => update((p) => ({ ...p, notes: { ...p.notes, [key]: text } })),
  setResumeBullets: (b: Progress["resumeBullets"]) => update((p) => ({ ...p, resumeBullets: b })),
  visitPlayground: (id: string) => update((p) => ({ ...p, playgrounds: { ...p.playgrounds, [id]: (p.playgrounds[id] ?? 0) + 1 } })),
  importJson: (text: string): { ok: true } | { ok: false; error: string } => {
    try {
      const raw = JSON.parse(text)
      const data = isObj(raw) && isObj(raw.progress) ? raw.progress : raw
      if (!isObj(data) || data.v !== 1) return { ok: false, error: "Not an academy progress file (missing v: 1)." }
      commit(sanitize(data))
      return { ok: true }
    } catch (e) {
      return { ok: false, error: String((e as Error).message) }
    }
  },
  exportJson: (): string => JSON.stringify({ app: "backend-engineering-academy", exportedAt: new Date().toISOString(), progress: state }, null, 2),
  reset: () => commit(emptyProgress()),
}
