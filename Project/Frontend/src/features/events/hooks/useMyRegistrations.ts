import { useInfiniteQuery } from "@tanstack/react-query"
import { getAuthenticatedSubject } from "@/features/auth"
import { EVENTS_PAGE_SIZE, type EventReads } from "../adapters/eventReads"
import type { EventScope, MyEventRegistration } from "../types/events"
import { useEventReads } from "./useEventReads"

/**
 * The signed-in user's persisted registrations, one page at a time (Stage 2):
 * `GET /api/group-events/registrations/me`. A `QUEUED` admission is not in
 * it; My events merges those from the per-event status read. Per-subject key
 * with the scope; read again on each visit; never polled.
 */
export function useMyRegistrations(scope: EventScope) {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()

  const query = useInfiniteQuery({
    queryKey: ["group-events", "mine", subject, scope],
    queryFn: ({ pageParam, signal }) =>
      (reads as EventReads).listMyEvents(
        { page: pageParam, size: EVENTS_PAGE_SIZE, scope },
        signal,
      ),
    initialPageParam: 0,
    getNextPageParam: (last) =>
      last.page + 1 < last.totalPages ? last.page + 1 : undefined,
    enabled: reads !== undefined && subject !== null,
    refetchOnMount: "always",
    retry: false,
    networkMode: "always",
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })

  const pages = query.data?.pages
  const registrations: MyEventRegistration[] | undefined =
    pages === undefined ? undefined : pages.flatMap((page) => page.items)
  return { query, registrations }
}

