import {
  queryOptions,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from "@tanstack/react-query"
import { getAuthenticatedSubject } from "@/features/auth"
import {
  EVENTS_PAGE_SIZE,
  EventNotFound,
  EventReadsUnavailable,
  selectEventReads,
  type EventReads,
} from "../adapters/eventReads"
import { normalizeEventId } from "../eventId"
import { readEventFacts, readEventFactsList } from "../model/eventFacts"
import type {
  EventScope,
  EventStatus,
  GroupEventFacts,
} from "../types/events"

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

/** The server-side filters of the list (Stage 2). Search is client-side. */
export type EventListFilters = {
  scope: EventScope
  /** `"ALL"` sends no status. */
  status: EventStatus | "ALL"
}

/**
 * The event list as the adapter supplies it, one page at a time (20 per
 * page). Per-subject key that includes the filters; read again on each visit
 * so counts are as fresh as the server's; never polled (spec section 18).
 * `events` is every loaded page, de-duplicated by id.
 */
export function useEventList({ scope, status }: EventListFilters) {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()

  const query = useInfiniteQuery({
    queryKey: ["group-events", "list", subject, scope, status],
    queryFn: async ({ pageParam, signal }) => {
      const page = await (reads as EventReads).listEvents(
        {
          page: pageParam,
          size: EVENTS_PAGE_SIZE,
          scope,
          status: status === "ALL" ? undefined : status,
        },
        signal,
      )
      return {
        ...page,
        // Checked once more here: a fixture adapter is typed, not trusted.
        items: readEventFactsList(page.items),
      }
    },
    initialPageParam: 0,
    getNextPageParam: (last) =>
      last.page + 1 < last.totalPages ? last.page + 1 : undefined,
    enabled: reads !== undefined && subject !== null,
    refetchOnMount: "always",
    ...READ_POLICY,
  })

  const pages = query.data?.pages
  const events = pages === undefined ? undefined : mergePages(pages)
  const totalItems = pages?.[pages.length - 1]?.totalItems ?? null
  return { query, events, totalItems }
}

function mergePages(
  pages: readonly { items: readonly GroupEventFacts[] }[],
): GroupEventFacts[] {
  const seen = new Set<string>()
  const events: GroupEventFacts[] = []
  for (const page of pages) {
    for (const event of page.items) {
      if (!seen.has(event.id)) {
        seen.add(event.id)
        events.push(event)
      }
    }
  }
  return events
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
