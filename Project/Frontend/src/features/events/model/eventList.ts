import type { EventStatus, GroupEventFacts } from "../types/events"

/** The most rows rendered at once (spec section 7.4). */
export const MAX_LISTED_EVENTS = 50

export type StatusFilter = EventStatus | "ALL"
export type SortOrder = "soonest" | "latest"

/** Statuses present in the data, in the order of the options. */
export function presentStatuses(events: readonly GroupEventFacts[]): EventStatus[] {
  const present = new Set(events.map((event) => event.status))
  return (["OPEN", "CANCELLED", "COMPLETED"] as const).filter((status) =>
    present.has(status),
  )
}

/**
 * The status pills (GE7): only statuses in the data, plus All when two or
 * more exist. Exactly one status, or none: no group at all.
 */
export function statusOptions(events: readonly GroupEventFacts[]): StatusFilter[] {
  const present = presentStatuses(events)
  return present.length >= 2 ? [...present, "ALL"] : []
}

/** Default = Open when present, otherwise All. */
export function defaultStatusFilter(events: readonly GroupEventFacts[]): StatusFilter {
  return presentStatuses(events).includes("OPEN") ? "OPEN" : "ALL"
}

/** The filter in force: with no pill group the list is simply every event. */
export function effectiveStatusFilter(
  events: readonly GroupEventFacts[],
  chosen: StatusFilter | null,
): StatusFilter {
  if (statusOptions(events).length === 0) {
    return "ALL"
  }
  const options = statusOptions(events)
  return chosen !== null && options.includes(chosen)
    ? chosen
    : defaultStatusFilter(events)
}

/** Case-insensitive substring over titles; instant; no request. */
export function filterEvents(
  events: readonly GroupEventFacts[],
  query: string,
  status: StatusFilter,
): GroupEventFacts[] {
  const needle = query.trim().toLowerCase()
  return events.filter(
    (event) =>
      (status === "ALL" || event.status === status) &&
      (needle === "" || (event.title ?? "").toLowerCase().includes(needle)),
  )
}

function startOf(event: GroupEventFacts): number | null {
  return event.startsAt === null ? null : Date.parse(event.startsAt)
}

/** Soonest first by default; ties by title, then id. No start sorts last. */
export function sortEvents(
  events: readonly GroupEventFacts[],
  order: SortOrder,
): GroupEventFacts[] {
  const direction = order === "soonest" ? 1 : -1
  return [...events].sort((a, b) => {
    const as = startOf(a)
    const bs = startOf(b)
    if (as !== bs) {
      if (as === null) {
        return 1
      }
      if (bs === null) {
        return -1
      }
      return (as - bs) * direction
    }
    const byTitle = (a.title ?? "").localeCompare(b.title ?? "")
    return byTitle !== 0 ? byTitle : a.id.localeCompare(b.id)
  })
}
