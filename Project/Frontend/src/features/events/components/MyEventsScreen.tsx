import { useMemo, useRef, useState, type Ref } from "react"
import { LoaderCircle, RotateCw } from "lucide-react"
import { Link } from "react-router-dom"
import { getAuthenticatedSubject } from "@/features/auth"
import { useDocumentTitle } from "@/lib/useDocumentTitle"
import { eventsContent } from "../eventsContent"
import {
  eventReadFailureOf,
  useEventFactsMany,
} from "../hooks/useEventReads"
import { useEventTrails } from "../hooks/useEventTrails"
import { displayTrailId } from "../presentation/demoEventPresentation"
import { useFocusAfterMore } from "../hooks/useFocusAfterMore"
import { useMyEventReads, type MyEventRead } from "../hooks/useMyEventReads"
import { useMyRegistrations } from "../hooks/useMyRegistrations"
import {
  rowsFromRegistrations,
  sessionCandidates,
  sessionRows,
  type MyEventRowModel,
} from "../model/myEvents"
import { readEventIds } from "../storage/eventSession"
import type { EventScope } from "../types/events"
import { EventRow, EventRowSkeletons } from "./EventRow"
import { EventsFrame, EventsTitleBlock } from "./EventsFrame"
import {
  EventsMoreButton,
  EventsRetryButton,
  EventsState,
} from "./EventsStates"

const content = eventsContent

/** One skeleton row per row being checked, at most this many (section 11.4). */
const MAX_SKELETONS = 5

const SCOPES: readonly EventScope[] = ["upcoming", "past"]

const SCOPE_LABELS: Record<EventScope, string> = {
  upcoming: content.controls.upcoming,
  past: content.controls.past,
}

/**
 * `/events/mine`: My events (FEATURE-015 section 11, Stage 2). The user's
 * persisted registrations come from the API a page at a time; events this
 * session opened or joined whose result is not listed yet (a queued request)
 * are merged in from the per-event status read, three reads at a time, at
 * most 20. The persisted record wins. Where the adapter cannot list
 * registrations (development fixtures), the page is the session list alone.
 */
export function MyEventsScreen() {
  useDocumentTitle(content.titles.mine)
  return (
    <EventsFrame>
      <MyEventsView />
    </EventsFrame>
  )
}

/** A read that says something is worth a row; not-registered is not. */
function wantsFacts(read: MyEventRead | undefined): boolean {
  return (
    read !== undefined &&
    ((read.kind === "status" && read.status !== "NOT_REGISTERED") ||
      read.kind === "failed")
  )
}

function MyEventsView() {
  const subject = getAuthenticatedSubject()
  const [scope, setScope] = useState<EventScope>("upcoming")
  // The session list as it stood when the page opened; a `404` removes rows below.
  const [sessionIds] = useState(() => readEventIds(subject))
  const { query: list, registrations } = useMyRegistrations(scope)
  const stateHeadingRef = useRef<HTMLHeadingElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const countRef = useRef<HTMLParagraphElement>(null)

  const listFailure =
    list.isError && registrations === undefined
      ? eventReadFailureOf(list.error)
      : null
  const sessionOnly = listFailure === "unavailable"
  const listFailed = listFailure !== null && !sessionOnly
  const listLoading = !sessionOnly && !listFailed && registrations === undefined

  const persisted = useMemo(() => registrations ?? [], [registrations])
  const candidateIds = useMemo(
    () =>
      listLoading || listFailed ? [] : sessionCandidates(sessionIds, persisted),
    [listLoading, listFailed, sessionIds, persisted],
  )

  const { reads, checking, recheckAll } = useMyEventReads(subject, candidateIds)
  const factIds = candidateIds.filter((id) => wantsFacts(reads.get(id)))
  const factsById = useEventFactsMany(factIds)

  const persistedRows = useMemo(() => rowsFromRegistrations(persisted), [persisted])
  const sessionRowList = sessionRows({
    candidates: candidateIds,
    reads,
    factsOf: (id) => {
      const entry = factsById.get(id)
      return { facts: entry?.facts ?? null, pending: entry?.pending ?? false }
    },
    scope: sessionOnly ? null : scope,
  })
  // A session row (a fresh request being read) replaces an older cancelled or
  // failed record of the same event.
  const sessionIdsShown = new Set(sessionRowList.map((row) => row.eventId))
  const rows: MyEventRowModel[] = [
    ...sessionRowList,
    ...persistedRows.filter((row) => !sessionIdsShown.has(row.eventId)),
  ]
  const rowIds = rows.map((row) => row.eventId)

  const pendingReads = candidateIds.filter((id) => reads.get(id)?.kind === "pending")
  const settled = pendingReads.length === 0
  const everyReadFailed =
    settled &&
    persistedRows.length === 0 &&
    candidateIds.length > 0 &&
    (sessionOnly || scope === "upcoming") &&
    candidateIds.every((id) => reads.get(id)?.kind === "failed")
  const partial = settled && sessionRowList.some((row) => row.state === null)

  const trails = useEventTrails(
    rows.map((row) => (row.facts === null ? null : displayTrailId(row.facts))),
  )

  const refreshing = list.isRefetching && !list.isFetchingNextPage
  const working = checking || refreshing
  // Only a list that was read is counted aloud: an unavailable list is never "0".
  const announcement = useMemo(
    () =>
      settled && !listLoading && !listFailed && !working
        ? content.mine.loaded(rows.length)
        : "",
    [settled, listLoading, listFailed, working, rows.length],
  )

  const markBeforeMore = useFocusAfterMore({
    ids: rowIds,
    fetching: list.isFetchingNextPage,
    hasMore: list.hasNextPage,
    listRef,
    fallbackRef: countRef,
  })

  const checkAll = () => {
    recheckAll()
    if (!sessionOnly) {
      void list.refetch()
    }
  }

  let body
  if (listFailed) {
    body = (
      <EventsState heading={content.mine.listFailed} headingRef={stateHeadingRef}>
        <EventsRetryButton
          working={list.isFetching}
          onRetry={() => void list.refetch()}
        />
      </EventsState>
    )
  } else if (listLoading || (rows.length === 0 && !settled)) {
    body = (
      <div className="events-list-region" aria-busy="true">
        <p role="status" className="sr-only">
          {content.mine.checkingAll}
        </p>
        <EventRowSkeletons count={Math.min(Math.max(pendingReads.length, 1), MAX_SKELETONS)} />
      </div>
    )
  } else if (everyReadFailed) {
    body = (
      <EventsState heading={content.mine.allFailed} headingRef={stateHeadingRef}>
        <EventsRetryButton working={working} onRetry={checkAll} />
      </EventsState>
    )
  } else if (rows.length === 0) {
    body = <EmptyState scope={scope} headingRef={stateHeadingRef} />
  } else {
    body = (
      <>
        {partial ? (
          <p className="events-partial">{content.mine.partial}</p>
        ) : null}
        <ul ref={listRef} className="event-list" aria-busy={!settled}>
          {rows.map((row) => (
            <EventRow
              key={row.eventId}
              eventId={row.eventId}
              event={row.facts}
              trail={
                row.facts?.trailId != null
                  ? trails.get(row.facts.trailId.toLowerCase())
                  : undefined
              }
              state={row.state}
              mode="mine"
              fromMine
            />
          ))}
        </ul>
        {!settled ? (
          <EventRowSkeletons count={Math.min(pendingReads.length, MAX_SKELETONS)} />
        ) : null}
        {list.isError && !sessionOnly ? (
          <div className="events-more-failed">
            <p>
              {list.isFetchNextPageError
                ? content.mine.moreFailed
                : content.refreshFailed}
            </p>
            <EventsRetryButton
              working={list.isFetching}
              onRetry={() => {
                if (list.isFetchNextPageError) {
                  markBeforeMore(rowIds)
                  void list.fetchNextPage()
                } else {
                  void list.refetch()
                }
              }}
            />
          </div>
        ) : list.hasNextPage ? (
          <EventsMoreButton
            working={list.isFetchingNextPage}
            label={content.mine.showMore}
            workingLabel={content.loadingMore}
            onMore={() => {
              markBeforeMore(rowIds)
              void list.fetchNextPage()
            }}
          />
        ) : null}
      </>
    )
  }

  const showCheckAll = !listFailed && !listLoading && (sessionOnly ? sessionIds.length > 0 : true)

  return (
    <>
      <EventsTitleBlock
        title={content.mine.title}
        support={
          sessionOnly ? content.mine.sessionOnly.support : content.mine.support
        }
        nav="mine"
      />

      {!sessionOnly && !listFailed ? (
        <fieldset className="events-field events-status events-mine-scope">
          <legend className="events-label">{content.controls.scope}</legend>
          <div className="events-pills">
            {SCOPES.map((option) => (
              <label key={option} className="events-pill">
                <input
                  type="radio"
                  name="events-mine-scope"
                  className="events-pill-input"
                  checked={scope === option}
                  onChange={() => setScope(option)}
                />
                <span className="events-pill-text">{SCOPE_LABELS[option]}</span>
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="events-caption-row">
        <p ref={countRef} tabIndex={-1} className="events-caption trip-focus-target">
          {sessionOnly ? content.mine.sessionOnly.caption : content.mine.caption}
        </p>
        {showCheckAll ? (
          <button
            type="button"
            className="trip-control events-quiet events-check-all"
            aria-disabled={working ? true : undefined}
            onClick={() => {
              if (!working) {
                checkAll()
              }
            }}
          >
            {working ? (
              <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
            ) : (
              <RotateCw aria-hidden="true" strokeWidth={2} />
            )}
            {working ? content.panel.checkingShort : content.mine.checkAll}
          </button>
        ) : null}
      </div>

      <p role="status" className="sr-only">
        {announcement}
      </p>

      {body}
    </>
  )
}

function EmptyState({
  scope,
  headingRef,
}: {
  scope: EventScope
  headingRef: Ref<HTMLHeadingElement>
}) {
  const upcoming = scope === "upcoming"
  return (
    <EventsState
      heading={upcoming ? content.mine.emptyHeading : content.mine.emptyPast}
      headingRef={headingRef}
      body={upcoming ? content.mine.emptyBody : content.mine.emptyPastBody}
    >
      {upcoming ? (
        <Link to="/events" className="trip-control events-primary">
          {content.mine.findEvents}
        </Link>
      ) : null}
    </EventsState>
  )
}
