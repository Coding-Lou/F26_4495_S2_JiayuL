import type { GroupEventFacts } from "../types/events"

/** How many cards the homepage teaser shows. */
export const HOMEPAGE_EVENT_COUNT = 4

/**
 * How many upcoming open events the homepage reads. More than it shows,
 * because test and benchmark records start earlier than the real events and
 * would otherwise push them out of the page.
 */
export const HOMEPAGE_READ_SIZE = 24

/**
 * Titles that mark records made by the product's own seeding ("Demo: ") and
 * by the Performance Lab ("Perf-Lab "). They are test and benchmark data: the
 * homepage teaser leaves them out. The Events page still lists everything,
 * because it shows the whole truth of what the backend holds.
 */
const NON_TEASER_TITLE_PREFIXES = ["Demo: ", "Perf-Lab "] as const

/** Whether an event may appear in the homepage teaser (the title rule only). */
export function isTeaserEvent(event: Pick<GroupEventFacts, "title">): boolean {
  const title = event.title
  return (
    title !== null &&
    !NON_TEASER_TITLE_PREFIXES.some((prefix) => title.startsWith(prefix))
  )
}

/**
 * The events of the homepage teaser: the first `limit` that pass the title
 * rule, in the order given (the server's, by start time).
 */
export function teaserEvents(
  events: readonly GroupEventFacts[],
  limit: number = HOMEPAGE_EVENT_COUNT,
): GroupEventFacts[] {
  return events.filter(isTeaserEvent).slice(0, limit)
}
