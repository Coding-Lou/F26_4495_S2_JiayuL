import { isEventId, normalizeEventId } from "../eventId"
import type {
  EventPage,
  EventStatus,
  GroupEventFacts,
  MyEventRegistration,
  PersistedRegistrationStatus,
} from "../types/events"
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
  const registeredCount = count(record.registeredCount)
  const seatsKnown =
    capacity !== null && capacity > 0 && registeredCount !== null

  return {
    id: normalizeEventId(record.id),
    title: text(record.title),
    description: text(record.description),
    trailId: isEventId(record.trailId) ? normalizeEventId(record.trailId) : null,
    // The two seat numbers are shown together or not at all.
    capacity: seatsKnown ? capacity : null,
    registeredCount: seatsKnown ? registeredCount : null,
    startsAt: isInstant(record.startsAt) ? record.startsAt : null,
    endsAt: isInstant(record.endsAt) ? record.endsAt : null,
    registrationOpensAt: isInstant(record.registrationOpensAt)
      ? record.registrationOpensAt
      : null,
    registrationClosesAt: isInstant(record.registrationClosesAt)
      ? record.registrationClosesAt
      : null,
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

/**
 * Whether the persisted registered count has reached capacity (GE44). The
 * count is eventually consistent, so this is a hint, never a reason to
 * withhold Register. Unknown is not full.
 */
export function registeredAtCapacity(event: GroupEventFacts): boolean {
  return (
    event.capacity !== null &&
    event.registeredCount !== null &&
    event.registeredCount >= event.capacity
  )
}

const PERSISTED_STATUSES: ReadonlySet<string> = new Set<PersistedRegistrationStatus>([
  "CONFIRMED",
  "PENDING",
  "REVIEW",
  "WAITLISTED",
  "CANCELLED",
  "FAILED",
])

/**
 * One persisted registration from `GET .../registrations/me`, reduced to
 * checked fields. Without a usable `eventId` it is dropped (null); an
 * unknown status is kept as null so the row says "Status unavailable"
 * instead of vanishing.
 */
export function readMyEventRegistration(
  value: unknown,
): MyEventRegistration | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (!isEventId(record.eventId)) {
    return null
  }
  return {
    registrationId: isEventId(record.registrationId)
      ? normalizeEventId(record.registrationId)
      : null,
    eventId: normalizeEventId(record.eventId),
    eventTitle: text(record.eventTitle),
    eventStartsAt: isInstant(record.eventStartsAt) ? record.eventStartsAt : null,
    eventEndsAt: isInstant(record.eventEndsAt) ? record.eventEndsAt : null,
    eventStatus:
      typeof record.eventStatus === "string" && STATUSES.has(record.eventStatus)
        ? (record.eventStatus as EventStatus)
        : null,
    registrationStatus:
      typeof record.registrationStatus === "string" &&
      PERSISTED_STATUSES.has(record.registrationStatus)
        ? (record.registrationStatus as PersistedRegistrationStatus)
        : null,
    registeredAt: isInstant(record.registeredAt) ? record.registeredAt : null,
  }
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
    ? value
    : null
}

/**
 * A page envelope `{ items, page, size, totalItems, totalPages }`, with each
 * item read by `readItem` (null drops it). Null when the envelope is not
 * usable: the caller reports that as a failed read, never as an empty page.
 */
export function readEventPage<T>(
  body: unknown,
  readItem: (value: unknown) => T | null,
): EventPage<T> | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null
  }
  const record = body as Record<string, unknown>
  const page = nonNegativeInteger(record.page)
  const size = nonNegativeInteger(record.size)
  const totalItems = nonNegativeInteger(record.totalItems)
  const totalPages = nonNegativeInteger(record.totalPages)
  if (
    !Array.isArray(record.items) ||
    page === null ||
    size === null ||
    totalItems === null ||
    totalPages === null
  ) {
    return null
  }
  const items: T[] = []
  for (const entry of record.items) {
    const item = readItem(entry)
    if (item !== null) {
      items.push(item)
    }
  }
  return { items, page, size, totalItems, totalPages }
}
