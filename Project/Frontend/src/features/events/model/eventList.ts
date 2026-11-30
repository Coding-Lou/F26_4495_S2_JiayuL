import type { EventStatus, GroupEventFacts } from "../types/events"

/**
 * The status filter the server applies (Stage 2: `status=` on the list).
 * `ALL` sends no status.
 */
export type StatusFilter = EventStatus | "ALL"

/** The options of the status pills, in order. All of them are always offered. */
export const STATUS_OPTIONS: readonly StatusFilter[] = [
  "ALL",
  "OPEN",
  "CANCELLED",
  "COMPLETED",
]

/**
 * Case-insensitive substring over the titles of the events already loaded;
 * instant; no request. It cannot see events on pages that are not loaded, and
 * the screen says so.
 */
export function filterByTitle(
  events: readonly GroupEventFacts[],
  query: string,
): GroupEventFacts[] {
  const needle = query.trim().toLowerCase()
  if (needle === "") {
    return [...events]
  }
  return events.filter((event) =>
    (event.title ?? "").toLowerCase().includes(needle),
  )
}
