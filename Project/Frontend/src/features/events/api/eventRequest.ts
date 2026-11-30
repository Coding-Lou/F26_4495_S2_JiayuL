import { NotAuthenticatedError } from "@/features/auth"
import { apiRequest, authenticatedApiRequest } from "@/services/apiClient"

/** The default client limit per request, reading the body included. */
export const EVENT_REQUEST_TIMEOUT_MS = 20_000

/**
 * What a failed response's body said, read once and best effort as a
 * `ProblemDetail` (CD section 1). Only its `code` (and the join's `outcome`) is kept; its text is never
 * shown or logged.
 */
export type EventProblem = {
  code: string | null
  /**
   * `503` bodies of the join carry `outcome: "UNKNOWN" | "NOT_EXECUTED"`. It
   * is read and kept for tests only: every `503` is uncertain whatever it
   * says (Stage 2).
   */
  outcome?: string
}

/** How a request ended, without interpretation. */
export type EventRequestOutcome =
  /** A `2xx`. `body` is null when it is empty or not JSON. */
  | { kind: "ok"; status: number; body: unknown }
  /** Any other response. */
  | { kind: "status"; status: number; problem: EventProblem }
  | { kind: "timeout" }
  /** No response: offline, refused, or abandoned. */
  | { kind: "network" }
  /** There is no session, so no request was made. */
  | { kind: "no-session" }

type EventRequestOptions = {
  /** Abandons the request. Join and cancel never pass one (D11). */
  cancel?: AbortSignal
  /** Overrides the default limit (the polling reads use 10 s). */
  timeoutMs?: number
}

const NO_PROBLEM: EventProblem = { code: null }

/** Sends one request and returns its response, or throws. */
type Send = (path: string, init: RequestInit) => Promise<Response>

/**
 * One authenticated request to activity-service, with a client time limit.
 * The token comes from the session for each request
 * (`authenticatedApiRequest`). Nothing about a request or a response is
 * logged, and a request carries no body unless the caller gives one.
 */
export function eventRequest(
  path: string,
  init: RequestInit,
  options: EventRequestOptions = {},
): Promise<EventRequestOutcome> {
  return run(authenticatedApiRequest, path, init, options)
}

/**
 * One request for public event data (the list and one event): no
 * `Authorization` header and no credentials, for every visitor, signed in
 * or not. The service reads these two paths without a token and refuses an
 * invalid one, so none is sent and none is asked for. It can never end as
 * `no-session`.
 */
export function publicEventRequest(
  path: string,
  { cancel, timeoutMs }: EventRequestOptions = {},
): Promise<Exclude<EventRequestOutcome, { kind: "no-session" }>> {
  return run(
    (target, init) => apiRequest(target, { ...init, credentials: "omit" }),
    path,
    { method: "GET" },
    { cancel, timeoutMs },
  ) as Promise<Exclude<EventRequestOutcome, { kind: "no-session" }>>
}

async function run(
  send: Send,
  path: string,
  init: RequestInit,
  { cancel, timeoutMs = EVENT_REQUEST_TIMEOUT_MS }: EventRequestOptions,
): Promise<EventRequestOutcome> {
  const controller = new AbortController()
  let timedOut = false

  const abandon = () => controller.abort()
  cancel?.addEventListener("abort", abandon)
  if (cancel?.aborted) {
    controller.abort()
  }

  const timer = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    let response: Response
    try {
      response = await send(path, { ...init, signal: controller.signal })
    } catch (error) {
      if (error instanceof NotAuthenticatedError) {
        return { kind: "no-session" }
      }
      return { kind: timedOut ? "timeout" : "network" }
    }

    let text: string
    try {
      text = await response.text()
    } catch {
      if (timedOut) {
        return { kind: "timeout" }
      }
      return response.ok
        ? { kind: "ok", status: response.status, body: null }
        : { kind: "status", status: response.status, problem: NO_PROBLEM }
    }

    if (!response.ok) {
      return {
        kind: "status",
        status: response.status,
        problem: readProblem(text),
      }
    }

    return { kind: "ok", status: response.status, body: parseJson(text) }
  } finally {
    window.clearTimeout(timer)
    cancel?.removeEventListener("abort", abandon)
  }
}

function parseJson(text: string): unknown {
  if (text.trim() === "") {
    return null
  }
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

function readProblem(text: string): EventProblem {
  const value = parseJson(text)
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return NO_PROBLEM
  }
  const record = value as Record<string, unknown>
  const problem: EventProblem = {
    code: typeof record.code === "string" ? record.code : null,
  }
  if (typeof record.outcome === "string") {
    problem.outcome = record.outcome
  }
  return problem
}
