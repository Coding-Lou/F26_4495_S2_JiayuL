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

/** `GroupEventResponse.status`. */
export type EventStatus = "OPEN" | "CANCELLED" | "COMPLETED"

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
  seatsTaken: number | null
  /** An ISO instant that parses, or null. */
  startsAt: string | null
  endsAt: string | null
  status: EventStatus | null
}
