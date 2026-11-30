/**
 * Group Events contract types (FEATURE-015, CD = `015-group-events-api-contract.md`).
 * Wire values stay canonical here and are mapped to words only where shown.
 */

/** `MyRegistrationStatusResponse.status` (CD section 2). */
export type RegistrationStatus =
  | "CONFIRMED"
  | "PENDING"
  | "QUEUED"
  | "REVIEW"
  | "WAITLISTED"
  | "NOT_REGISTERED"

/** The business reasons a join is refused with `409` (CD section 2). */
export type JoinRefusal = "FULL" | "NOT_OPEN" | "CLOSED" | "CANCELLED"

/**
 * Why a registration the backend accepted later ended as `FAILED` (Stage 2
 * contract: `GET .../registrations/me` answers `{ status: "FAILED", reason }`).
 */
export type RegistrationFailureReason =
  | "CANCELLED"
  | "NOT_OPEN"
  | "CLOSED"
  | "FULL"
  | "EVENT_NOT_FOUND"
  | "PROCESSING_FAILED"

/** `GroupEventResponse.status`. */
export type EventStatus = "OPEN" | "CANCELLED" | "COMPLETED"

/** The scopes a list can be asked for (the API also has `all`; the UI offers these two). */
export type EventScope = "upcoming" | "past"

/** A page as memory-service and plan-service send it. */
export type EventPage<T> = {
  items: T[]
  page: number
  size: number
  totalItems: number
  totalPages: number
}

/** The statuses a persisted registration can have (`MyEventRegistration`). */
export type PersistedRegistrationStatus =
  | "CONFIRMED"
  | "PENDING"
  | "REVIEW"
  | "WAITLISTED"
  | "CANCELLED"
  | "FAILED"

/**
 * What an event-reads adapter supplies (spec section 4.1): facts only, never
 * registration status. Each field is a checked value or null; a null field is
 * left out of the screen, never replaced by a guess (section 4.1). `id` is a
 * lower-case UUID: an event without one is dropped.
 */
export type GroupEventFacts = {
  id: string
  title: string | null
  description: string | null
  trailId: string | null
  capacity: number | null
  /**
   * The persisted count of confirmed registrations, eventually consistent.
   * Shown as "N of M registered"; never as a live "seats left" figure.
   */
  registeredCount: number | null
  /** An ISO instant that parses, or null. */
  startsAt: string | null
  endsAt: string | null
  /** The registration window, shown as information; never used to decide eligibility. */
  registrationOpensAt: string | null
  registrationClosesAt: string | null
  status: EventStatus | null
}

/**
 * One persisted registration of the signed-in user, with the facts of its
 * event that the list carries (`GET /api/group-events/registrations/me`).
 * A null field is left out of the screen.
 */
export type MyEventRegistration = {
  registrationId: string | null
  eventId: string
  eventTitle: string | null
  eventStartsAt: string | null
  eventEndsAt: string | null
  eventStatus: EventStatus | null
  /** Null when the backend sent a value this client does not know. */
  registrationStatus: PersistedRegistrationStatus | null
  registeredAt: string | null
}
