import { queryOptions, useQueries, useQuery } from "@tanstack/react-query"
import { getAuthenticatedSubject } from "@/features/auth"
import {
  EventNotFound,
  EventReadsUnavailable,
  selectEventReads,
  type EventReads,
} from "../adapters/eventReads"
import { normalizeEventId } from "../eventId"
import { readEventFacts, readEventFactsList } from "../model/eventFacts"
import type { GroupEventFacts } from "../types/events"

/** Why an event read produced no facts (spec sections 4.2, 7.5, 8.6). */
export type EventReadFailure = "unavailable" | "failed" | "not-found"

export function eventReadFailureOf(error: unknown): EventReadFailure {
  if (error instanceof EventReadsUnavailable) {
    return "unavailable"
  }
  if (error instanceof EventNotFound) {
    return "not-found"
  }
  return "failed"
}

/**
 * The adapter in force for this session. In production it is the
 * "not available" one; in development with the flag, the fixtures, loaded
 * here by a dynamic import. It never changes while the page is open.
 */
export function useEventReads(): EventReads | undefined {
  return useQuery({
    queryKey: ["group-events", "reads"],
    queryFn: selectEventReads,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    networkMode: "always",
  }).data
}

const READ_POLICY = {
  retry: false,
  networkMode: "always",
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
} as const

/**
 * The event list as the adapter supplies it. Per-subject key; no request
 * from here goes beyond the adapter (production: none at all), and nothing
 * polls (spec section 18).
 */
export function useEventList() {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()

  return useQuery({
    queryKey: ["group-events", "list", subject],
    queryFn: async ({ signal }): Promise<GroupEventFacts[]> => {
      return readEventFactsList(await (reads as EventReads).listEvents(signal))
    },
    enabled: reads !== undefined && subject !== null,
    ...READ_POLICY,
  })
}

function eventFactsQueryOptions(
  reads: EventReads | undefined,
  subject: string | null,
  id: string | null,
) {
  return queryOptions({
    queryKey: ["group-events", "detail", subject, id],
    queryFn: async ({ signal }): Promise<GroupEventFacts | null> => {
      const event = await (reads as EventReads).getEvent(id as string, signal)
      const facts = readEventFacts(event)
      // Facts for another event are not this event's facts.
      return facts !== null && facts.id === id ? facts : null
    },
    enabled: reads !== undefined && subject !== null && id !== null,
    ...READ_POLICY,
  })
}

/**
 * One event's facts from the adapter: `null` when it has none for that id.
 * The registration panel does not wait for this (D5).
 */
export function useEventFacts(eventId: string | null) {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()
  const id = eventId !== null ? normalizeEventId(eventId) : null
  return useQuery(eventFactsQueryOptions(reads, subject, id))
}

/** The facts of several events (My events), sharing the detail's keys. */
export function useEventFactsMany(ids: readonly string[]) {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()

  return useQueries({
    queries: ids.map((id) => eventFactsQueryOptions(reads, subject, id)),
    combine: (results) =>
      new Map(
        ids.map((id, index) => [
          id,
          {
            facts: results[index].data ?? null,
            pending: results[index].isPending,
          },
        ]),
      ),
  })
}
