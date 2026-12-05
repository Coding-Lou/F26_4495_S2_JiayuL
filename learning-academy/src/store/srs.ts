/**
 * Spaced repetition scheduler (a documented simplification of SM-2).
 *
 *  - New card: ease 2.5, interval 0.
 *  - Again: lapse; interval resets to 0 and the card is due again in 10 minutes; ease -0.2 (min 1.3).
 *  - Hard:  interval = max(1, interval * 1.2) days; ease -0.15.
 *  - Good:  first review 1 day, second 3 days, then interval * ease.
 *  - Easy:  first review 3 days, then interval * ease * 1.3; ease +0.15.
 *
 * Priority: due cards first, cards with more lapses before others, then oldest due.
 */
export type Grade = "again" | "hard" | "good" | "easy"

export interface CardState {
  ease: number
  interval: number // days
  due: number // epoch ms
  reps: number
  lapses: number
  lastGrade?: Grade
  history: { at: number; grade: Grade }[]
}

const DAY = 86_400_000
export const newCard = (now: number): CardState => ({ ease: 2.5, interval: 0, due: now, reps: 0, lapses: 0, history: [] })

export function schedule(prev: CardState | undefined, grade: Grade, now: number): CardState {
  const c = prev ?? newCard(now)
  let { ease, interval, reps, lapses } = c
  let due: number
  switch (grade) {
    case "again":
      lapses += 1
      ease = Math.max(1.3, ease - 0.2)
      interval = 0
      reps = 0
      due = now + 10 * 60_000
      break
    case "hard":
      ease = Math.max(1.3, ease - 0.15)
      interval = Math.max(1, interval * 1.2)
      reps += 1
      due = now + interval * DAY
      break
    case "good":
      interval = reps === 0 ? 1 : reps === 1 ? 3 : interval * ease
      reps += 1
      due = now + interval * DAY
      break
    case "easy":
      ease = ease + 0.15
      interval = reps === 0 ? 3 : interval * ease * 1.3
      reps += 1
      due = now + interval * DAY
      break
  }
  interval = Math.round(interval * 100) / 100
  return { ease: Math.round(ease * 100) / 100, interval, due, reps, lapses, lastGrade: grade, history: [...c.history, { at: now, grade }].slice(-30) }
}

export function isDue(c: CardState | undefined, now: number): boolean {
  return !c || c.due <= now
}

export function prioritize<T extends { id: string }>(cards: T[], states: Record<string, CardState>, now: number): T[] {
  return [...cards]
    .filter((x) => isDue(states[x.id], now))
    .sort((a, b) => {
      const sa = states[a.id], sb = states[b.id]
      const la = sa?.lapses ?? 0, lb = sb?.lapses ?? 0
      if (la !== lb) return lb - la
      return (sa?.due ?? 0) - (sb?.due ?? 0)
    })
}

/** Forgotten recently: last grade "again" within the past 7 days. */
export function recentlyForgotten(c: CardState | undefined, now: number): boolean {
  if (!c) return false
  const last = c.history.at(-1)
  return !!last && last.grade === "again" && now - last.at < 7 * DAY
}
