import type {
  CancelResult,
  JoinResult,
  ReadResult,
} from "../api/registration"
import type {
  JoinRefusal,
  RegistrationFailureReason,
  RegistrationStatus,
} from "../types/events"

/**
 * The registration state machine of FEATURE-015 (spec section 9, CD section
 * 3). It is pure and framework-free: `transition(model, action)` returns the
 * next model and the effects the caller must run, and does nothing itself.
 * The state is always derived from the last authoritative backend response;
 * a request outcome alone never produces `confirmed`, and nothing here is
 * optimistic.
 */

/** What the backend last said about the user, shown as "Last known". */
export type LastKnown = "confirmed" | "processing" | "review" | "waitlisted"

/** Which uncertain request left the outcome open. */
export type UnknownOrigin = "join" | "cancel" | "poll" | "read"

export type RegistrationState =
  | { kind: "checking" }
  | { kind: "not-registered" }
  | { kind: "joining" }
  | { kind: "processing" }
  | { kind: "processing-delayed" }
  /** `notCancelled`: the last cancel did not apply (GE80). */
  | { kind: "confirmed"; notCancelled: boolean }
  | { kind: "review" }
  | { kind: "waitlisted" }
  | { kind: "rejected"; reason: JoinRefusal }
  | { kind: "not-completed" }
  | {
      kind: "unknown"
      origin: UnknownOrigin
      lastKnown: LastKnown | null
      /** One automatic status read is on its way (never a join). */
      recovering: boolean
    }
  | { kind: "status-unavailable" }
  | { kind: "event-not-found" }
  /** Overlays of `confirmed`. */
  | { kind: "cancelling-confirm" }
  | { kind: "cancelling" }

export type StateKind = RegistrationState["kind"]

/**
 * A one-shot message the presentation turns into a live-region line:
 * `seq` makes a repeat of the same kind a new event (spec section 9.6).
 */
export type RegistrationSignal = {
  seq: number
  kind:
    | "no-change"
    | "still-unconfirmed"
    | "cancelled"
}

export type RegistrationModel = {
  state: RegistrationState
  /** A user-started status read is running (Check status / Check again / Try again). */
  working: boolean
  /** Consecutive failed polling reads. */
  pollFailures: number
  /** The event id is in the session list (D8): set by Register or a read. */
  recorded: boolean
  signal: RegistrationSignal | null
}

/** Where a status read was made, which decides how its answer is read. */
export type ReadOrigin =
  /** The visit's first read. */
  | "first"
  /** A user-started read. */
  | "user"
  /** The one automatic read after an uncertain outcome. */
  | "recovery"
  /** The read that decides a cancel. */
  | "post-cancel"
  /** A polling read inside the budget. */
  | "poll"
  /** The read made when the polling budget ends. */
  | "poll-final"

export type Action =
  /** The panel mounted (or Try again after a failed first read is `retry`). */
  | { type: "visit" }
  | { type: "register" }
  | { type: "join-result"; result: JoinResult }
  | { type: "read-result"; origin: ReadOrigin; result: ReadResult }
  /** Check status / Check again / Try again. */
  | { type: "retry" }
  | { type: "cancel-open" }
  | { type: "cancel-keep" }
  | { type: "cancel-confirm" }
  | { type: "cancel-result"; result: CancelResult }

export type Effect =
  | { type: "read"; origin: "first" | "user" | "recovery" | "post-cancel" }
  | { type: "join" }
  | { type: "cancel" }
  /** One bounded poll run. The loop never starts a second. */
  | { type: "start-poll" }
  | { type: "stop-poll" }
  | { type: "schedule-recovery"; delayMs: number }
  | { type: "record-id" }
  | { type: "forget-id" }

export type Transition = { model: RegistrationModel; effects: Effect[] }

/** One automatic read this long after an uncertain outcome (spec section 9.2). */
export const RECOVERY_DELAY_MS = 2000
/** Consecutive polling failures that end a run in `unknown` (spec section 10). */
export const POLL_FAILURE_LIMIT = 3

export function initialModel(): RegistrationModel {
  return {
    state: { kind: "checking" },
    working: false,
    pollFailures: 0,
    recorded: false,
    signal: null,
  }
}

/** States from which Register, or Try again (a new join), is offered (D10). */
function canJoinFrom(state: RegistrationState): boolean {
  return (
    state.kind === "not-registered" ||
    state.kind === "not-completed" ||
    (state.kind === "rejected" &&
      (state.reason === "FULL" || state.reason === "NOT_OPEN"))
  )
}

export function lastKnownOf(state: RegistrationState): LastKnown | null {
  switch (state.kind) {
    case "confirmed":
    case "cancelling-confirm":
    case "cancelling":
      return "confirmed"
    case "processing":
    case "processing-delayed":
      return "processing"
    case "review":
      return "review"
    case "waitlisted":
      return "waitlisted"
    default:
      return null
  }
}

/** The state a backend status maps to (CD section 3). */
function stateOfStatus(
  status: RegistrationStatus,
  afterQueued: boolean,
): RegistrationState {
  switch (status) {
    case "CONFIRMED":
      return { kind: "confirmed", notCancelled: false }
    case "QUEUED":
    case "PENDING":
      return { kind: "processing" }
    case "REVIEW":
      return { kind: "review" }
    case "WAITLISTED":
      return { kind: "waitlisted" }
    case "NOT_REGISTERED":
      return afterQueued ? { kind: "not-completed" } : { kind: "not-registered" }
  }
}

/**
 * `FAILED` with a reason (Stage 2): the four business refusals read like the
 * refusals of a join; anything else is the neutral "couldn't complete". Both
 * are terminal and hold no registration.
 */
function stateOfFailure(reason: RegistrationFailureReason): RegistrationState {
  switch (reason) {
    case "FULL":
    case "NOT_OPEN":
    case "CLOSED":
    case "CANCELLED":
      return { kind: "rejected", reason }
    case "EVENT_NOT_FOUND":
    case "PROCESSING_FAILED":
      return { kind: "not-completed" }
  }
}

function withSignal(
  model: RegistrationModel,
  kind: RegistrationSignal["kind"],
): RegistrationModel {
  return { ...model, signal: { seq: (model.signal?.seq ?? 0) + 1, kind } }
}

/** Effects that follow entering `next` from `previous`. */
function entryEffects(
  previous: RegistrationState,
  next: RegistrationState,
): Effect[] {
  const effects: Effect[] = []
  if (next.kind === "processing" && previous.kind !== "processing") {
    effects.push({ type: "start-poll" })
  }
  if (previous.kind === "processing" && next.kind !== "processing") {
    effects.push({ type: "stop-poll" })
  }
  return effects
}

function moveTo(
  model: RegistrationModel,
  next: RegistrationState,
): Transition {
  return {
    model: { ...model, state: next, pollFailures: 0 },
    effects: entryEffects(model.state, next),
  }
}

function toUnknown(
  model: RegistrationModel,
  origin: UnknownOrigin,
  lastKnown: LastKnown | null,
  recovering: boolean,
): Transition {
  const next: RegistrationState = {
    kind: "unknown",
    origin,
    lastKnown,
    recovering,
  }
  const effects = entryEffects(model.state, next)
  if (recovering) {
    effects.push({ type: "schedule-recovery", delayMs: RECOVERY_DELAY_MS })
  }
  return { model: { ...model, state: next, pollFailures: 0 }, effects }
}

function notFound(model: RegistrationModel): Transition {
  const effects: Effect[] = [
    ...entryEffects(model.state, { kind: "event-not-found" }),
    { type: "forget-id" },
  ]
  return {
    model: {
      ...model,
      state: { kind: "event-not-found" },
      working: false,
      recorded: false,
      pollFailures: 0,
    },
    effects,
  }
}

/** A successful status read marks the id as touched, once (spec section 4.5). */
function recordOnce(model: RegistrationModel, transition: Transition): Transition {
  if (model.recorded) {
    return transition
  }
  return {
    model: { ...transition.model, recorded: true },
    effects: [...transition.effects, { type: "record-id" }],
  }
}

export function transition(
  model: RegistrationModel,
  action: Action,
): Transition {
  switch (action.type) {
    case "visit":
      return {
        model: initialModel(),
        effects: [{ type: "stop-poll" }, { type: "read", origin: "first" }],
      }

    case "register":
      if (!canJoinFrom(model.state)) {
        // The duplicate guard: Register is not offered here, or a join is
        // already in flight.
        return { model, effects: [] }
      }
      return {
        model: {
          ...model,
          state: { kind: "joining" },
          pollFailures: 0,
          recorded: true,
        },
        // The id is recorded before the request is sent (spec section 4.5).
        effects: [{ type: "record-id" }, { type: "join" }],
      }

    case "join-result":
      return model.state.kind === "joining"
        ? onJoinResult(model, action.result)
        : { model, effects: [] }

    case "read-result":
      return onReadResult(model, action.origin, action.result)

    case "retry": {
      const kind = model.state.kind
      const retryable =
        kind === "unknown" ||
        kind === "status-unavailable" ||
        kind === "processing-delayed" ||
        kind === "review" ||
        kind === "waitlisted"
      if (!retryable || model.working) {
        return { model, effects: [] }
      }
      return {
        model: { ...model, working: true },
        effects: [{ type: "read", origin: "user" }],
      }
    }

    case "cancel-open":
      return model.state.kind === "confirmed"
        ? {
            model: { ...model, state: { kind: "cancelling-confirm" } },
            effects: [],
          }
        : { model, effects: [] }

    case "cancel-keep":
      return model.state.kind === "cancelling-confirm"
        ? {
            model: {
              ...model,
              state: { kind: "confirmed", notCancelled: false },
            },
            effects: [],
          }
        : { model, effects: [] }

    case "cancel-confirm":
      return model.state.kind === "cancelling-confirm"
        ? {
            model: { ...model, state: { kind: "cancelling" } },
            effects: [{ type: "cancel" }],
          }
        : { model, effects: [] }

    case "cancel-result":
      return model.state.kind === "cancelling"
        ? onCancelResult(model, action.result)
        : { model, effects: [] }
  }
}

function onJoinResult(model: RegistrationModel, result: JoinResult): Transition {
  switch (result.kind) {
    case "queued":
      // 202 is processing, never registered.
      return moveTo(model, { kind: "processing" })

    case "state": {
      if (result.status === "NOT_REGISTERED") {
        // Not expected from a join: the outcome is uncertain, so one read
        // decides (spec section 9.1).
        return toUnknown(model, "join", null, true)
      }
      return moveTo(model, stateOfStatus(result.status, false))
    }

    case "refused":
      return moveTo(model, { kind: "rejected", reason: result.reason })

    case "not-found":
      return notFound(model)

    case "uncertain":
      if (result.cause === "no-session") {
        // Nothing was processed; the authentication layer takes over.
        return moveTo(model, { kind: "not-registered" })
      }
      // 503 (either code), timeout, network, an unmapped 4xx: never failure,
      // never success, and the join is never repeated.
      return toUnknown(model, "join", null, true)
  }
}

function onCancelResult(
  model: RegistrationModel,
  result: CancelResult,
): Transition {
  switch (result.kind) {
    case "sent":
      // 204 proves nothing: a status read decides (CD section 3).
      return { model, effects: [{ type: "read", origin: "post-cancel" }] }
    case "not-found":
      return notFound(model)
    case "failed":
      if (result.cause === "no-session") {
        return moveTo(model, { kind: "confirmed", notCancelled: false })
      }
      return toUnknown(model, "cancel", "confirmed", true)
  }
}

function onReadResult(
  model: RegistrationModel,
  origin: ReadOrigin,
  result: ReadResult,
): Transition {
  const state = model.state

  // A result that arrives in a state that no longer wants it is dropped.
  const accepted =
    (origin === "first" && state.kind === "checking") ||
    (origin === "user" && model.working) ||
    (origin === "recovery" &&
      state.kind === "unknown" &&
      state.recovering) ||
    (origin === "post-cancel" && state.kind === "cancelling") ||
    ((origin === "poll" || origin === "poll-final") &&
      state.kind === "processing")
  if (!accepted) {
    return { model, effects: [] }
  }

  const settled: RegistrationModel =
    origin === "user" ? { ...model, working: false } : model

  if (result.kind === "not-found") {
    return notFound(settled)
  }

  if (result.kind === "failed") {
    return onReadFailed(settled, origin)
  }

  const read =
    result.kind === "registration-failed"
      ? moveTo(settled, stateOfFailure(result.reason))
      : onReadStatus(settled, origin, result.status)
  const recorded = recordOnce(settled, read)
  return origin === "user" ? withUserSignal(model, recorded) : recorded
}

function onReadFailed(
  model: RegistrationModel,
  origin: ReadOrigin,
): Transition {
  const state = model.state

  switch (origin) {
    case "first":
      // Nothing was sent, so nothing is uncertain (spec section 9.1).
      return moveTo(model, { kind: "status-unavailable" })

    case "user": {
      // The state the user pressed in stays; only the working text ends.
      const kind = state.kind
      const signalKind =
        kind === "unknown" || kind === "status-unavailable"
          ? "still-unconfirmed"
          : "no-change"
      const next: RegistrationModel =
        kind === "unknown" ? { ...model, state: { ...state, recovering: false } } : model
      return { model: withSignal(next, signalKind), effects: [] }
    }

    case "recovery":
      return {
        model: {
          ...model,
          state: state.kind === "unknown" ? { ...state, recovering: false } : state,
        },
        effects: [],
      }

    case "post-cancel":
      return toUnknown(model, "cancel", "confirmed", false)

    case "poll":
    case "poll-final": {
      const failures = model.pollFailures + 1
      if (failures >= POLL_FAILURE_LIMIT) {
        return toUnknown(model, "poll", "processing", false)
      }
      if (origin === "poll-final") {
        // The budget is spent and the answer is still open: the request has
        // not failed.
        return moveTo(model, { kind: "processing-delayed" })
      }
      return { model: { ...model, pollFailures: failures }, effects: [] }
    }
  }
}

function onReadStatus(
  model: RegistrationModel,
  origin: ReadOrigin,
  status: RegistrationStatus,
): Transition {
  const state = model.state

  if (origin === "poll" || origin === "poll-final") {
    if (status === "QUEUED" || status === "PENDING") {
      if (origin === "poll-final") {
        return moveTo(model, { kind: "processing-delayed" })
      }
      return { model: { ...model, pollFailures: 0 }, effects: [] }
    }
    return moveTo(model, stateOfStatus(status, true))
  }

  const cancelled =
    status === "NOT_REGISTERED" &&
    (origin === "post-cancel" ||
      (state.kind === "unknown" && state.origin === "cancel"))
  const notCancelled =
    status === "CONFIRMED" &&
    (origin === "post-cancel" ||
      (state.kind === "unknown" && state.origin === "cancel"))

  if (state.kind === "processing-delayed" && origin === "user") {
    if (status === "QUEUED" || status === "PENDING") {
      // A new bounded run starts (spec section 9.2, Check again).
      return {
        model: { ...model, state: { kind: "processing" }, pollFailures: 0 },
        effects: [{ type: "start-poll" }],
      }
    }
  }

  const next = stateOfStatus(status, false)
  const moved = moveTo(
    model,
    next.kind === "confirmed" && notCancelled
      ? { kind: "confirmed", notCancelled: true }
      : next,
  )
  return cancelled ? { ...moved, model: withSignal(moved.model, "cancelled") } : moved
}

/**
 * A user-started read that did not change what is shown says so (spec section
 * 9.6): "No change yet." for processing, review, and waitlisted;
 * "We still couldn't confirm your status." for unknown and unavailable.
 */
function withUserSignal(
  before: RegistrationModel,
  read: Transition,
): Transition {
  const after = read.model
  const stayed =
    after.state.kind === before.state.kind ||
    (before.state.kind === "processing-delayed" &&
      after.state.kind === "processing")
  if (!stayed || after.signal !== before.signal) {
    return read
  }
  const signalKind =
    after.state.kind === "unknown" || after.state.kind === "status-unavailable"
      ? "still-unconfirmed"
      : "no-change"
  return { ...read, model: withSignal(after, signalKind) }
}
