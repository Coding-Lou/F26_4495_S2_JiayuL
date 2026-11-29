import type { GroupEventFacts } from "../types/events"

/**
 * Event reads (FEATURE-015 section 4): the one boundary through which event
 * facts reach the screens. The backend has no read API for events (CD section
 * 4), so the production implementation says so, deterministically, and the
 * screens show their designed limited states. The adapter supplies facts
 * only; it never supplies registration status, which always comes from the
 * registration endpoints (D4).
 */

/**
 * The backend has no read API: a typed, expected, deterministic outcome. A
 * retry cannot change it, so the UI offers none, and it is never an empty
 * list, a zero, or an error alert.
 */
export class EventReadsUnavailable extends Error {
  constructor() {
    super("Event reads are not available")
    this.name = "EventReadsUnavailable"
  }
}

/** The one transient failure: a read that could work later. */
export class EventReadsFailed extends Error {
  constructor() {
    super("Event reads failed")
    this.name = "EventReadsFailed"
  }
}

/** An adapter that can prove the event does not exist (section 4.2). */
export class EventNotFound extends Error {
  constructor() {
    super("Event not found")
    this.name = "EventNotFound"
  }
}

export type EventReads = {
  listEvents: (signal: AbortSignal) => Promise<GroupEventFacts[]>
  /** `null`: this adapter has no facts for that id. */
  getEvent: (id: string, signal: AbortSignal) => Promise<GroupEventFacts | null>
  /** Events the user is registered for. */
  listMyEvents: (signal: AbortSignal) => Promise<GroupEventFacts[]>
  /**
   * The development label's text (GE19). Present only on the fixture
   * adapter, so the string ships only with the fixtures.
   */
  readonly notice?: string
}

/** Production: every read is unavailable, with no network request. */
export const productionEventReads: EventReads = {
  listEvents: () => Promise.reject(new EventReadsUnavailable()),
  getEvent: () => Promise.reject(new EventReadsUnavailable()),
  listMyEvents: () => Promise.reject(new EventReadsUnavailable()),
}

/**
 * Chooses the adapter (D3). Fixtures run only when `import.meta.env.DEV` is
 * true and the explicit flag is set, and are loaded by a dynamic import
 * inside that branch: in a production build both conditions are replaced by
 * constants, the branch is removed, and the fixture module, its strings, and
 * its environment names are not in the bundle.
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
  return productionEventReads
}
