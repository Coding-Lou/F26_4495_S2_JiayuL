/**
 * The polling schedule of FEATURE-015 (spec section 10). Polling applies only
 * while a registration is `processing`, on the event's detail route.
 */

/** The first read comes this long after entering `processing`. */
export const POLL_FIRST_DELAY_MS = 1000

/** The waits after the first read; the last one repeats. */
export const POLL_STEP_DELAYS_MS: readonly number[] = [
  1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000,
]

/** Visible time one poll run may last before its final read. */
export const POLL_BUDGET_MS = 60_000

/** The wait before read number `index` (0 is the first read). */
export function pollDelayMs(index: number): number {
  if (index <= 0) {
    return POLL_FIRST_DELAY_MS
  }
  return POLL_STEP_DELAYS_MS[Math.min(index - 1, POLL_STEP_DELAYS_MS.length - 1)]
}

/**
 * What the next wait is: the scheduled delay, or, when the budget would end
 * first, only the rest of the budget followed by the final read.
 */
export function nextPollStep(
  index: number,
  visibleElapsedMs: number,
): { waitMs: number; final: boolean } {
  const remaining = POLL_BUDGET_MS - visibleElapsedMs
  const delay = pollDelayMs(index)
  return remaining <= delay
    ? { waitMs: Math.max(0, remaining), final: true }
    : { waitMs: delay, final: false }
}
