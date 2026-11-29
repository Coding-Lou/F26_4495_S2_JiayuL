import { isEventId, normalizeEventId } from "../eventId"
import type { EventStatus, GroupEventFacts } from "../types/events"
import { isInstant } from "./eventTime"

const STATUSES: ReadonlySet<string> = new Set<EventStatus>([
  "OPEN",
  "CANCELLED",
  "COMPLETED",
])

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null
}

/**
 * One untrusted event from an adapter, reduced to checked facts (spec
 * section 4.1). A field that fails its check becomes null and is left out of
 * the screen, never a zero or a guess; an event without a usable `id` is
 * dropped (null).
 */
export function readEventFacts(value: unknown): GroupEventFacts | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (!isEventId(record.id)) {
    return null
  }

  const capacity = count(record.capacity)
  const seatsTaken = count(record.seatsTaken)
  const seatsKnown =
    capacity !== null && capacity > 0 && seatsTaken !== null

  return {
    id: normalizeEventId(record.id),
    title: text(record.title),
    description: text(record.description),
    trailId: isEventId(record.trailId) ? normalizeEventId(record.trailId) : null,
    // The two seat numbers are shown together or not at all.
    capacity: seatsKnown ? capacity : null,
    seatsTaken: seatsKnown ? seatsTaken : null,
    startsAt: isInstant(record.startsAt) ? record.startsAt : null,
    endsAt: isInstant(record.endsAt) ? record.endsAt : null,
    status:
      typeof record.status === "string" && STATUSES.has(record.status)
        ? (record.status as EventStatus)
        : null,
  }
}

/** Checked facts for a list, de-duplicated by id, in the adapter's order. */
export function readEventFactsList(value: unknown): GroupEventFacts[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const events: GroupEventFacts[] = []
  for (const item of value) {
    const event = readEventFacts(item)
    if (event !== null && !seen.has(event.id)) {
      seen.add(event.id)
      events.push(event)
    }
  }
  return events
}

/** Whether the listed seats are all taken (GE44). Unknown is not full. */
export function seatsAllTaken(event: GroupEventFacts): boolean {
  return (
    event.capacity !== null &&
    event.seatsTaken !== null &&
    event.seatsTaken >= event.capacity
  )
}
