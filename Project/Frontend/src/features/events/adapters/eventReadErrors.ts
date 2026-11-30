/**
 * An adapter with nothing to offer for a read. In production none says this
 * (a read that cannot be answered is `EventReadsFailed`); the development
 * fixtures say it for My events and when no sample ids are configured. A retry
 * cannot change it, so the UI offers none, and it is never an empty list.
 */
export class EventReadsUnavailable extends Error {
  constructor() {
    super("Event reads are not available")
    this.name = "EventReadsUnavailable"
  }
}

/** Why a read failed. Never shown; the screens say "couldn't be loaded". */
export type EventReadsFailure =
  /** No session, or `401`: the authentication layer takes over. */
  | "session"
  /** `403`. */
  | "forbidden"
  /** A `5xx`, timeout, or no response. */
  | "service"
  /** A response this client cannot read. */
  | "unexpected"

/** The one transient failure: a read that could work later. Never a silent empty list. */
export class EventReadsFailed extends Error {
  readonly reason: EventReadsFailure
  constructor(reason: EventReadsFailure = "service") {
    super("Event reads failed")
    this.name = "EventReadsFailed"
    this.reason = reason
  }
}

/** An adapter that can prove the event does not exist (section 4.2). */
export class EventNotFound extends Error {
  constructor() {
    super("Event not found")
    this.name = "EventNotFound"
  }
}

