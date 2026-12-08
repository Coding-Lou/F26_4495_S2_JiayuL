import type { Question } from "../content/schema"

export type Answer =
  | { kind: "choice"; ids: string[] }
  | { kind: "order"; order: number[] }
  | { kind: "text"; text: string }

export const normalize = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[;。.]$/, "")

export function isOpen(q: Question) {
  return q.format === "open" || q.format === "testdesign"
}

/** Deterministic grading for objective formats. Open formats return null (self-assessed). */
export function grade(q: Question, a: Answer): boolean | null {
  if (isOpen(q)) return null
  if (q.format === "order") {
    if (a.kind !== "order" || !q.orderItems) return false
    return a.order.length === q.orderItems.length && a.order.every((v, i) => v === i)
  }
  if (q.format === "complete") {
    if (a.kind !== "text") return false
    const t = normalize(a.text)
    return (q.accepted ?? []).some((x) => normalize(x) === t)
  }
  if (a.kind !== "choice") return false
  const correct = new Set((q.options ?? []).filter((o) => o.correct).map((o) => o.id))
  const chosen = new Set(a.ids)
  if (chosen.size !== correct.size) return false
  for (const id of chosen) if (!correct.has(id)) return false
  return true
}

/** Seeded shuffle (mulberry32) so a question always shows the same scramble; never returns the identity when n > 1. */
export function shuffledOrder(n: number, seed: string): number[] {
  let h = 2166136261
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  let s = h >>> 0
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const arr = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  if (n > 1 && arr.every((v, i) => v === i)) [arr[0], arr[1]] = [arr[1], arr[0]]
  return arr
}
