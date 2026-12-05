import type { Lesson } from "../content/schema"

/**
 * Spreads lessons over days by estimated minutes and daily study hours. Lessons already
 * mastered are skipped; lessons flagged as gaps are moved to the front (after their prerequisites
 * would normally be satisfied by order).
 */
export function schedulePlan(lessons: Lesson[], dailyHours: number, opts: { skip?: Set<string>; boost?: Set<string>; maxDays?: number } = {}): Lesson[][] {
  const budget = Math.max(30, Math.round(dailyHours * 60))
  const list = lessons.filter((l) => !opts.skip?.has(l.id))
  const boosted = list.filter((l) => opts.boost?.has(l.id))
  const rest = list.filter((l) => !opts.boost?.has(l.id))
  const ordered = [...boosted, ...rest]
  const days: Lesson[][] = []
  let cur: Lesson[] = []
  let used = 0
  for (const l of ordered) {
    if (cur.length && used + l.estMinutes > budget) {
      days.push(cur)
      cur = []
      used = 0
    }
    cur.push(l)
    used += l.estMinutes
  }
  if (cur.length) days.push(cur)
  return opts.maxDays ? days.slice(0, opts.maxDays) : days
}
