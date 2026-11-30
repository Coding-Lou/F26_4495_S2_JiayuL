import type { MyEventRead } from "../hooks/useMyEventReads"
import type {
  GroupEventFacts,
  MyEventRegistration,
  PersistedRegistrationStatus,
} from "../types/events"
import { rowStateOf, rowStateOfRegistration, type RowState } from "./rowState"

/**
 * My events (FEATURE-015 Stage 2): the user's persisted registrations from
 * the API, merged with the events this session opened or joined whose result
 * the API does not list yet (a `QUEUED` admission is not persisted). Pure:
 * no request, no clock but the `now` it is given.
 */

export type MyEventRowModel = {
  eventId: string
  /** Facts for the row: from the registration, or from the adapter. */
  facts: GroupEventFacts | null
  /** Null reads as "Status unavailable". */
  state: RowState | null
  source: "registration" | "session"
}

const ACTIVE: ReadonlySet<PersistedRegistrationStatus> = new Set([
  "CONFIRMED",
  "PENDING",
  "REVIEW",
  "WAITLISTED",
])

/** Active registrations first, then the latest `registeredAt`. */
function betterRegistration(
  a: MyEventRegistration,
  b: MyEventRegistration,
): boolean {
  const activeA = a.registrationStatus !== null && ACTIVE.has(a.registrationStatus)
  const activeB = b.registrationStatus !== null && ACTIVE.has(b.registrationStatus)
  if (activeA !== activeB) {
    return activeA
  }
  // `a` is the candidate, `b` the current choice: the later record wins.
  return Date.parse(a.registeredAt ?? "") > Date.parse(b.registeredAt ?? "")
}

function factsOfRegistration(registration: MyEventRegistration): GroupEventFacts {
  return {
    id: registration.eventId,
    title: registration.eventTitle,
    description: null,
    trailId: null,
    capacity: null,
    registeredCount: null,
    startsAt: registration.eventStartsAt,
    endsAt: registration.eventEndsAt,
    registrationOpensAt: null,
    registrationClosesAt: null,
    status: registration.eventStatus,
  }
}

/**
 * One row per event, in the server's order. An event with several records
 * (cancelled, then registered again) shows the active one.
 */
export function rowsFromRegistrations(
  registrations: readonly MyEventRegistration[],
): MyEventRowModel[] {
  const chosen = new Map<string, MyEventRegistration>()
  for (const registration of registrations) {
    const current = chosen.get(registration.eventId)
    if (current === undefined || betterRegistration(registration, current)) {
      chosen.set(registration.eventId, registration)
    }
  }
  const seen = new Set<string>()
  const rows: MyEventRowModel[] = []
  for (const registration of registrations) {
    if (seen.has(registration.eventId)) {
      continue
    }
    seen.add(registration.eventId)
    const winner = chosen.get(registration.eventId) as MyEventRegistration
    rows.push({
      eventId: winner.eventId,
      facts: factsOfRegistration(winner),
      state: rowStateOfRegistration(winner.registrationStatus),
      source: "registration",
    })
  }
  return rows
}

/**
 * The session ids the persisted list does not already settle. An ACTIVE persisted
 * record wins; a cancelled or failed one does not, because the user may have
 * registered again since and that new request (still `QUEUED`) is not persisted,
 * so its status is read.
 */
export function sessionCandidates(
  sessionIds: readonly string[],
  persisted: readonly MyEventRegistration[],
): string[] {
  const known = new Set(
    persisted
      .filter(
        (registration) =>
          registration.registrationStatus !== null && ACTIVE.has(registration.registrationStatus),
      )
      .map((registration) => registration.eventId),
  )
  return sessionIds.filter((id) => !known.has(id))
}

/**
 * Read results that say an event is not yet in the persisted list because it
 * is not persisted (`QUEUED`) or is still being written (`PENDING`): they
 * belong to the upcoming view without any facts.
 */
function isInFlight(read: MyEventRead): boolean {
  return (
    read.kind === "status" &&
    (read.status === "QUEUED" || read.status === "PENDING")
  )
}

export type SessionFacts = {
  facts: GroupEventFacts | null
  pending: boolean
}

/**
 * The session rows to show beside the persisted ones. `scope` is null in
 * session-only mode (the API has no list), where every active event shows.
 * A read that failed is shown as "Status unavailable" in the upcoming view
 * (never hidden); a not-registered or removed event is not shown.
 */
export function sessionRows({
  candidates,
  reads,
  factsOf,
  scope,
  now = Date.now(),
}: {
  candidates: readonly string[]
  reads: ReadonlyMap<string, MyEventRead>
  factsOf: (id: string) => SessionFacts
  scope: "upcoming" | "past" | null
  now?: number
}): MyEventRowModel[] {
  const rows: MyEventRowModel[] = []
  for (const id of candidates) {
    const read = reads.get(id)
    if (read === undefined || read.kind === "pending" || read.kind === "gone") {
      continue
    }
    const { facts, pending } = factsOf(id)

    if (read.kind === "failed") {
      if (scope === null || scope === "upcoming") {
        rows.push({ eventId: id, facts, state: null, source: "session" })
      }
      continue
    }
    if (read.status === "NOT_REGISTERED") {
      continue
    }

    if (scope !== null) {
      let placed: "upcoming" | "past" = "upcoming"
      if (!isInFlight(read)) {
        if (pending) {
          // Not placed until its dates are known.
          continue
        }
        const ended = facts?.endsAt != null && Date.parse(facts.endsAt) < now
        placed = ended ? "past" : "upcoming"
      }
      if (placed !== scope) {
        continue
      }
    }
    rows.push({ eventId: id, facts, state: rowStateOf(read.status), source: "session" })
  }
  return rows
}
