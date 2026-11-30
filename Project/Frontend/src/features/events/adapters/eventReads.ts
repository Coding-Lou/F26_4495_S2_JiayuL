import type {
  EventPage,
  EventScope,
  EventStatus,
  GroupEventFacts,
  MyEventRegistration,
} from "../types/events"
import { apiEventReads } from "./apiEventReads"

export {
  EventNotFound,
  EventReadsFailed,
  EventReadsUnavailable,
  type EventReadsFailure,
} from "./eventReadErrors"

/**
 * Event reads (FEATURE-015 section 4): the one boundary through which event
 * facts reach the screens. Since Stage 2 the production implementation calls
 * the three read endpoints of activity-service (`apiEventReads`). The adapter
 * supplies facts and the user's persisted registrations only; it never
 * supplies the live registration status, which always comes from the
 * registration endpoints (D4).
 */

export const EVENTS_PAGE_SIZE = 20

export type ListEventsParams = {
  /** Zero-based. */
  page: number
  size: number
  scope: EventScope
  /** Absent = every status. */
  status?: EventStatus
}

export type ListMyEventsParams = {
  page: number
  size: number
  scope: EventScope
}

export type EventReads = {
  listEvents: (
    params: ListEventsParams,
    signal: AbortSignal,
  ) => Promise<EventPage<GroupEventFacts>>
  /** `null`: this adapter has no facts for that id. */
  getEvent: (id: string, signal: AbortSignal) => Promise<GroupEventFacts | null>
  /** The user's persisted registrations (never a QUEUED admission). */
  listMyEvents: (
    params: ListMyEventsParams,
    signal: AbortSignal,
  ) => Promise<EventPage<MyEventRegistration>>
  /**
   * The development label's text (GE19). Present only on the fixture
   * adapter, so the string ships only with the fixtures.
   */
  readonly notice?: string
}

/**
 * Chooses the adapter (D3). Fixtures run only when `import.meta.env.DEV` is
 * true and the explicit flag is set, and are loaded by a dynamic import
 * inside that branch: in a production build both conditions are replaced by
 * constants, the branch is removed, and the fixture module, its strings, and
 * its environment names are not in the bundle. Otherwise the real API.
 */
export async function selectEventReads(): Promise<EventReads> {
  if (
    import.meta.env.DEV &&
    import.meta.env.VITE_GROUP_EVENTS_FIXTURES === "true"
  ) {
    const { createFixtureEventReads } = await import(
      "./fixtures/fixtureEventReads"
    )
    return createFixtureEventReads()
  }
  return apiEventReads
}
