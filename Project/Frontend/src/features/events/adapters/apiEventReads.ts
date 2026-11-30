import {
  eventRequest,
  publicEventRequest,
  type EventRequestOutcome,
} from "../api/eventRequest"
import { normalizeEventId } from "../eventId"
import {
  readEventFacts,
  readEventPage,
  readMyEventRegistration,
} from "../model/eventFacts"
import { EventNotFound, EventReadsFailed } from "./eventReadErrors"
import type {
  EventReads,
  ListEventsParams,
  ListMyEventsParams,
} from "./eventReads"

/**
 * The production adapter (FEATURE-015 Stage 2): the three read endpoints of
 * activity-service. The list and one event are public reads and go through
 * the tokenless request layer for every visitor; the user's own registrations
 * need a token and go through the authenticated one. All of them are `GET`s;
 * `POST /api/group-events` (create) is never sent.
 *
 * Every failure is `EventReadsFailed` (an error state with Try again): never
 * an empty list, never fixtures. `404 EVENT_NOT_FOUND` on one event is
 * `EventNotFound`.
 */
const BASE = "/api/group-events"

type Failure = Exclude<EventRequestOutcome, { kind: "ok" }>

function failureOf(outcome: Failure): EventReadsFailed {
  switch (outcome.kind) {
    case "no-session":
      return new EventReadsFailed("session")
    case "status":
      if (outcome.status === 401) {
        return new EventReadsFailed("session")
      }
      if (outcome.status === 403) {
        return new EventReadsFailed("forbidden")
      }
      return new EventReadsFailed("service")
    default:
      return new EventReadsFailed("service")
  }
}

async function read(
  path: string,
  signal: AbortSignal,
  visibility: "public" | "private",
): Promise<Extract<EventRequestOutcome, { kind: "ok" }>> {
  const outcome =
    visibility === "public"
      ? await publicEventRequest(path, { cancel: signal })
      : await eventRequest(path, { method: "GET" }, { cancel: signal })
  if (outcome.kind !== "ok") {
    throw failureOf(outcome)
  }
  return outcome
}

function listPath(
  path: string,
  params: Record<string, string | number | undefined>,
): string {
  const query = new URLSearchParams()
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(name, String(value))
    }
  }
  return `${path}?${query.toString()}`
}

export const apiEventReads: EventReads = {
  async listEvents(params: ListEventsParams, signal) {
    const { body } = await read(
      listPath(BASE, {
        page: params.page,
        size: params.size,
        scope: params.scope,
        status: params.status,
      }),
      signal,
      "public",
    )
    const page = readEventPage(body, readEventFacts)
    if (page === null) {
      throw new EventReadsFailed("unexpected")
    }
    return page
  },

  async getEvent(id, signal) {
    const path = `${BASE}/${encodeURIComponent(normalizeEventId(id))}`
    const outcome = await publicEventRequest(path, { cancel: signal })
    if (outcome.kind === "ok") {
      const facts = readEventFacts(outcome.body)
      if (facts === null) {
        throw new EventReadsFailed("unexpected")
      }
      return facts
    }
    if (
      outcome.kind === "status" &&
      outcome.status === 404 &&
      outcome.problem.code === "EVENT_NOT_FOUND"
    ) {
      throw new EventNotFound()
    }
    throw failureOf(outcome)
  },

  async listMyEvents(params: ListMyEventsParams, signal) {
    const { body } = await read(
      listPath(`${BASE}/registrations/me`, {
        page: params.page,
        size: params.size,
        scope: params.scope,
      }),
      signal,
      "private",
    )
    const page = readEventPage(body, readMyEventRegistration)
    if (page === null) {
      throw new EventReadsFailed("unexpected")
    }
    return page
  },
}
