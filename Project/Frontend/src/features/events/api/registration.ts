import { normalizeEventId } from "../eventId"
import type {
  JoinRefusal,
  RegistrationFailureReason,
  RegistrationStatus,
} from "../types/events"
import { eventRequest, type EventRequestOutcome } from "./eventRequest"

/**
 * The registration layer (CD sections 2 and 3): join, status, and cancel for
 * one event. These are the only requests Group Events sends to
 * activity-service; `POST /api/group-events` (create) is never sent. They
 * always reach the real backend, whatever adapter supplies event facts (D4).
 */

/** The per-read limit of a polling read (spec section 10). */
export const STATUS_READ_TIMEOUT_MS = 10_000

const STATUSES: ReadonlySet<string> = new Set<RegistrationStatus>([
  "CONFIRMED",
  "PENDING",
  "QUEUED",
  "REVIEW",
  "WAITLISTED",
  "NOT_REGISTERED",
])

const FAILURE_REASONS: ReadonlySet<string> = new Set<RegistrationFailureReason>([
  "CANCELLED",
  "NOT_OPEN",
  "CLOSED",
  "FULL",
  "EVENT_NOT_FOUND",
  "PROCESSING_FAILED",
])

const REFUSALS: ReadonlySet<string> = new Set<JoinRefusal>([
  "FULL",
  "NOT_OPEN",
  "CLOSED",
  "CANCELLED",
])

/**
 * Why a request left its outcome open. `code` is the backend's own error
 * code when it sent one (`SEAT_COUNTER_NOT_READY`,
 * `REDIS_ADMISSION_UNAVAILABLE`, ...); it is kept for the state machine and
 * tests and is never shown (spec section 14.2).
 */
export type Uncertain = {
  cause:
    | "timeout"
    | "network"
    /** A `5xx`, `503` included. */
    | "service"
    /** An answer this client cannot use: an unmapped status or a body that is not a status. */
    | "unexpected"
    /** The session ended or the token was refused; the auth layer takes over. */
    | "no-session"
  http: number | null
  code: string | null
  /**
   * `"UNKNOWN"` or `"NOT_EXECUTED"` when a `503` body said so. Never read by
   * the state machine and never shown: a `503` is uncertain either way.
   */
  outcome?: "UNKNOWN" | "NOT_EXECUTED"
}

export type JoinResult =
  /** `202`: admitted to the processing queue. Not registered. */
  | { kind: "queued" }
  /** `200`: an active registration exists; the body's status. */
  | { kind: "state"; status: RegistrationStatus }
  /** `409` with a known business reason. */
  | { kind: "refused"; reason: JoinRefusal }
  /** `404 EVENT_NOT_FOUND`. */
  | { kind: "not-found" }
  | ({ kind: "uncertain" } & Uncertain)

export type ReadResult =
  | { kind: "status"; status: RegistrationStatus }
  /**
   * `{ status: "FAILED", reason }`: a permanent asynchronous rejection. The
   * user holds no registration; they may try again where the reason allows.
   */
  | { kind: "registration-failed"; reason: RegistrationFailureReason }
  | { kind: "not-found" }
  | ({ kind: "failed" } & Uncertain)

export type CancelResult =
  /** `2xx`. Proves nothing: a status read must follow (CD section 3). */
  | { kind: "sent" }
  | { kind: "not-found" }
  | ({ kind: "failed" } & Uncertain)

function basePath(eventId: string): string {
  return `/api/group-events/${encodeURIComponent(normalizeEventId(eventId))}/registrations`
}

/** `{ status, registration }` of CD section 2: only `status` is used. */
export function readStatusBody(body: unknown): RegistrationStatus | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null
  }
  const status = (body as Record<string, unknown>).status
  return typeof status === "string" && STATUSES.has(status)
    ? (status as RegistrationStatus)
    : null
}

/**
 * A status read's body: an active state, or `FAILED` with its reason (Stage
 * 2). A reason this client does not know reads as `PROCESSING_FAILED`, the
 * neutral "couldn't complete" answer. Null when the body is neither.
 */
export function readStatusReadBody(
  body: unknown,
):
  | { kind: "status"; status: RegistrationStatus }
  | { kind: "registration-failed"; reason: RegistrationFailureReason }
  | null {
  if (typeof body === "object" && body !== null && !Array.isArray(body)) {
    const record = body as Record<string, unknown>
    if (record.status === "FAILED") {
      const reason = record.reason
      return {
        kind: "registration-failed",
        reason:
          typeof reason === "string" && FAILURE_REASONS.has(reason)
            ? (reason as RegistrationFailureReason)
            : "PROCESSING_FAILED",
      }
    }
  }
  const status = readStatusBody(body)
  return status === null ? null : { kind: "status", status }
}

function uncertainOf(
  outcome: Exclude<EventRequestOutcome, { kind: "ok" }>,
): Uncertain {
  switch (outcome.kind) {
    case "no-session":
      return { cause: "no-session", http: null, code: null }
    case "timeout":
      return { cause: "timeout", http: null, code: null }
    case "network":
      return { cause: "network", http: null, code: null }
    case "status": {
      const uncertain: Uncertain = {
        cause:
          outcome.status === 401
            ? "no-session"
            : outcome.status >= 500
              ? "service"
              : "unexpected",
        http: outcome.status,
        code: outcome.problem.code,
      }
      if (
        outcome.problem.outcome === "UNKNOWN" ||
        outcome.problem.outcome === "NOT_EXECUTED"
      ) {
        uncertain.outcome = outcome.problem.outcome
      }
      return uncertain
    }
  }
}

const EVENT_NOT_FOUND = "EVENT_NOT_FOUND"

function isEventNotFound(
  outcome: Extract<EventRequestOutcome, { kind: "status" }>,
): boolean {
  return outcome.status === 404 && outcome.problem.code === EVENT_NOT_FOUND
}

/**
 * Join (CD section 2). No body. Never retried here and never abandoned by
 * navigation: an abandoned join would leave its outcome ambiguous (D11).
 */
export async function joinRegistration(eventId: string): Promise<JoinResult> {
  const outcome = await eventRequest(basePath(eventId), { method: "POST" })

  if (outcome.kind === "ok") {
    if (outcome.status === 202) {
      return { kind: "queued" }
    }
    const status = readStatusBody(outcome.body)
    return status === null
      ? { kind: "uncertain", cause: "unexpected", http: outcome.status, code: null }
      : { kind: "state", status }
  }

  if (outcome.kind === "status") {
    if (isEventNotFound(outcome)) {
      return { kind: "not-found" }
    }
    const code = outcome.problem.code
    if (outcome.status === 409 && code !== null && REFUSALS.has(code)) {
      return { kind: "refused", reason: code as JoinRefusal }
    }
  }

  return { kind: "uncertain", ...uncertainOf(outcome) }
}

/**
 * The caller's registration state for one event (CD section 2): the only way
 * to see the outcome of a join. `cancel` abandons it (navigation, a stopped
 * poll).
 */
export async function readRegistrationStatus(
  eventId: string,
  cancel?: AbortSignal,
  timeoutMs?: number,
): Promise<ReadResult> {
  const outcome = await eventRequest(
    `${basePath(eventId)}/me`,
    { method: "GET" },
    { cancel, timeoutMs },
  )

  if (outcome.kind === "ok") {
    return (
      readStatusReadBody(outcome.body) ?? {
        kind: "failed",
        cause: "unexpected",
        http: outcome.status,
        code: null,
      }
    )
  }

  if (outcome.kind === "status" && isEventNotFound(outcome)) {
    return { kind: "not-found" }
  }
  return { kind: "failed", ...uncertainOf(outcome) }
}

/**
 * Cancel (CD section 2). `204` is returned even when nothing was cancelled,
 * so the caller always follows it with a status read.
 */
export async function cancelRegistration(
  eventId: string,
): Promise<CancelResult> {
  const outcome = await eventRequest(basePath(eventId), { method: "DELETE" })

  if (outcome.kind === "ok") {
    return { kind: "sent" }
  }
  if (outcome.kind === "status" && isEventNotFound(outcome)) {
    return { kind: "not-found" }
  }
  return { kind: "failed", ...uncertainOf(outcome) }
}
