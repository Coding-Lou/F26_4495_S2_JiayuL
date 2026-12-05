import { describe, expect, it, beforeEach } from "vitest"
import { grade, normalize, shuffledOrder } from "./quiz"
import { schedule, prioritize, newCard, isDue, recentlyForgotten } from "../store/srs"
import { sanitize, emptyProgress, actions, getProgress, __reloadProgress, STORAGE_KEY } from "../store/progress"
import { schedulePlan } from "../store/plan"
import { lessonStatus } from "../store/mastery"
import type { Lesson, Question } from "../content/schema"
import { search } from "./search"
import { buildDbFrames } from "../sims/sim-a-db-concurrency"

const L = (en: string) => ({ en, zh: "中文" + en })
const single: Question = { id: "t.single", category: "redis", difficulty: "foundation", format: "single", prompt: L("p"), hints: [L("h")], explanation: L("e"), options: [{ id: "a", text: L("a"), correct: false, why: L("no") }, { id: "b", text: L("b"), correct: true, why: L("yes") }] }
const multi: Question = { ...single, id: "t.multi", format: "multi", options: [{ id: "a", text: L("a"), correct: true, why: L("y") }, { id: "b", text: L("b"), correct: true, why: L("y") }, { id: "c", text: L("c"), correct: false, why: L("n") }] }

describe("quiz grading", () => {
  it("grades single choice", () => {
    expect(grade(single, { kind: "choice", ids: ["b"] })).toBe(true)
    expect(grade(single, { kind: "choice", ids: ["a"] })).toBe(false)
  })
  it("requires the exact set for multi choice", () => {
    expect(grade(multi, { kind: "choice", ids: ["a", "b"] })).toBe(true)
    expect(grade(multi, { kind: "choice", ids: ["a"] })).toBe(false)
    expect(grade(multi, { kind: "choice", ids: ["a", "b", "c"] })).toBe(false)
  })
  it("grades order and complete formats", () => {
    const order: Question = { ...single, id: "t.o", format: "order", options: undefined, orderItems: [L("1"), L("2"), L("3")] }
    expect(grade(order, { kind: "order", order: [0, 1, 2] })).toBe(true)
    expect(grade(order, { kind: "order", order: [1, 0, 2] })).toBe(false)
    const comp: Question = { ...single, id: "t.c", format: "complete", options: undefined, accepted: ["XACK"] }
    expect(grade(comp, { kind: "text", text: "  xack " })).toBe(true)
    expect(normalize("A  B.")).toBe("a b")
  })
  it("never auto-grades open questions", () => {
    expect(grade({ ...single, format: "open", options: undefined, rubric: [L("x"), L("y")], modelAnswer: L("m") }, { kind: "text", text: "anything" })).toBeNull()
  })
  it("shuffles deterministically and never returns the solved order", () => {
    expect(shuffledOrder(5, "seed")).toEqual(shuffledOrder(5, "seed"))
    for (let n = 2; n < 8; n++) expect(shuffledOrder(n, "x" + n)).not.toEqual([...Array(n).keys()])
  })
})

describe("spaced repetition", () => {
  const now = 1_700_000_000_000
  it("follows the documented intervals", () => {
    let c = schedule(undefined, "good", now)
    expect(c.interval).toBe(1)
    c = schedule(c, "good", now)
    expect(c.interval).toBe(3)
    c = schedule(c, "good", now)
    expect(c.interval).toBeCloseTo(7.5)
  })
  it("again resets, counts a lapse and comes back in 10 minutes", () => {
    const c = schedule(schedule(undefined, "good", now), "again", now)
    expect(c.interval).toBe(0)
    expect(c.lapses).toBe(1)
    expect(c.due).toBe(now + 600_000)
    expect(recentlyForgotten(c, now + 1000)).toBe(true)
  })
  it("easy raises ease, hard lowers it but not below 1.3", () => {
    expect(schedule(undefined, "easy", now).ease).toBeGreaterThan(2.5)
    let c = newCard(now)
    for (let i = 0; i < 20; i++) c = schedule(c, "hard", now)
    expect(c.ease).toBe(1.3)
  })
  it("prioritizes due cards with more lapses first", () => {
    const states = { a: { ...newCard(now), lapses: 0, due: now - 10 }, b: { ...newCard(now), lapses: 3, due: now - 5 }, c: { ...newCard(now), due: now + 99999 } }
    expect(prioritize([{ id: "a" }, { id: "b" }, { id: "c" }], states, now).map((x) => x.id)).toEqual(["b", "a"])
    expect(isDue(undefined, now)).toBe(true)
  })
})

describe("progress persistence", () => {
  beforeEach(() => { localStorage.clear(); __reloadProgress() })
  it("persists to localStorage and survives a reload", () => {
    actions.recordAnswer("q.x", true)
    actions.setLessonFlag("m05-lua-admission", "understood", true)
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).quiz["q.x"].correct).toBe(1)
    __reloadProgress()
    expect(getProgress().lessons["m05-lua-admission"].understood).toBe(true)
  })
  it("round-trips export and import, and rejects foreign files", () => {
    actions.gradeCard("fc.x", "good")
    const json = actions.exportJson()
    actions.reset()
    expect(getProgress().cards["fc.x"]).toBeUndefined()
    expect(actions.importJson(json)).toEqual({ ok: true })
    expect(getProgress().cards["fc.x"].reps).toBe(1)
    expect(actions.importJson('{"hello":1}').ok).toBe(false)
    expect(actions.importJson("not json").ok).toBe(false)
  })
  it("sanitizes unknown or malformed fields", () => {
    const p = sanitize({ v: 1, goal: "nonsense", dailyHours: 99, bookmarks: ["a", 3], extra: true })
    expect(p.goal).toBe(emptyProgress().goal)
    expect(p.dailyHours).toBe(2)
    expect(p.bookmarks).toEqual(["a"])
    expect(sanitize({ v: 2 })).toEqual(emptyProgress())
  })
})

describe("mastery rubric", () => {
  const lesson = { id: "x", moduleId: "m05", order: 1, title: L("t"), depth: "concept", estMinutes: 10, prereqs: [], goals: [], businessProblem: L("b"), solution: L("s"), recall: [], quizIds: [], summary: { keyPoints: [], misconceptions: [] } } as Lesson
  it("reading alone never marks a lesson mastered", () => {
    const p = { ...emptyProgress(), lessons: { x: { viewedAt: 1 } } }
    const s = lessonStatus(lesson, p)
    expect(s.viewed).toBe(true)
    expect(s.mastered).toBe(false)
  })
  it("requires understanding, quiz, implementation and English", () => {
    const p = { ...emptyProgress(), lessons: { x: { viewedAt: 1, understood: true, english: true } } }
    expect(lessonStatus(lesson, p).mastered).toBe(true)
    expect(lessonStatus({ ...lesson, exerciseId: "ex.y" }, p).mastered).toBe(false)
  })
})

describe("plan scheduling", () => {
  const mk = (id: string, m: number) => ({ id, estMinutes: m }) as Lesson
  it("packs lessons into days by daily hours, skipping mastered and boosting gaps", () => {
    const days = schedulePlan([mk("a", 60), mk("b", 60), mk("c", 60), mk("d", 30)], 2, { skip: new Set(["b"]), boost: new Set(["d"]) })
    expect(days.map((d) => d.map((l) => l.id))).toEqual([["d", "a"], ["c"]])
  })
})

describe("search and simulations", () => {
  it("finds the exemplar lesson by keyword in either language", () => {
    expect(search("lua admission", (v) => v.en).some((h) => h.to === "/lesson/m05-lua-admission")).toBe(true)
    expect(search("原子准入", (v) => v.zh).some((h) => h.to === "/lesson/m05-lua-admission")).toBe(true)
  })
  it("sim A: unsafe oversells, every safe strategy never exceeds capacity", () => {
    for (const txs of [2, 3, 5]) {
      for (const rem of [1, 2, 3]) {
        const unsafe = buildDbFrames("unsafe", txs, rem).at(-1)!.state
        expect(unsafe.registrations).toBe(10 - rem + txs)
        for (const v of ["conditional", "optimistic", "pessimistic"]) {
          const f = buildDbFrames(v, txs, rem).at(-1)!.state
          expect(f.registrations, `${v} ${txs} ${rem}`).toBeLessThanOrEqual(f.capacity)
          expect(f.taken).toBe(f.registrations)
          expect(f.registrations).toBe(Math.min(10, 10 - rem + txs))
        }
      }
    }
  })
})

import { sanitizeMermaid } from "../components/Mermaid"
describe("mermaid sanitizer", () => {
  it("escapes semicolons only in sequence message text", () => {
    expect(sanitizeMermaid("sequenceDiagram\n  A->>B: BEGIN; INSERT; COMMIT")).toBe("sequenceDiagram\n  A->>B: BEGIN#59; INSERT#59; COMMIT")
    expect(sanitizeMermaid("flowchart LR\n  A[x;y] --> B")).toBe("flowchart LR\n  A[x;y] --> B")
  })
})
