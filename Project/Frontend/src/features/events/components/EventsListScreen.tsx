import { useEffect, useMemo, useRef, useState } from "react"
import { Search, X } from "lucide-react"
import { Link } from "react-router-dom"
import { getAuthenticatedSubject } from "@/features/auth"
import { useDocumentTitle } from "@/lib/useDocumentTitle"
import { eventsContent } from "../eventsContent"
import {
  eventReadFailureOf,
  useEventList,
  useEventReads,
} from "../hooks/useEventReads"
import { useEventTrails } from "../hooks/useEventTrails"
import { displayTrailId } from "../presentation/demoEventPresentation"
import { useEventsAudience } from "../hooks/useEventsAudience"
import { useFocusAfterMore } from "../hooks/useFocusAfterMore"
import {
  filterByTitle,
  STATUS_OPTIONS,
  type StatusFilter,
} from "../model/eventList"
import { freshSnapshot } from "../state/snapshots"
import { rowStateOf } from "../model/rowState"
import type { EventScope } from "../types/events"
import { EventRow, EventRowSkeletons } from "./EventRow"
import { EventsFrame, EventsTitleBlock } from "./EventsFrame"
import {
  EventsMoreButton,
  EventsRetryButton,
  EventsState,
} from "./EventsStates"

const content = eventsContent

/** The count is announced this long after the user stops changing it. */
const COUNT_ANNOUNCE_DELAY_MS = 400

const STATUS_LABELS: Record<StatusFilter, string> = {
  OPEN: content.controls.open,
  CANCELLED: content.controls.cancelled,
  COMPLETED: content.controls.completed,
  ALL: content.controls.all,
}

const SCOPES: readonly EventScope[] = ["upcoming", "past"]

const SCOPE_LABELS: Record<EventScope, string> = {
  upcoming: content.controls.upcoming,
  past: content.controls.past,
}

/**
 * `/events`: event discovery (FEATURE-015 section 7, Stage 2). The list comes
 * from the API a page at a time; the scope and status filters are the
 * server's; the text search only filters what is loaded, and says so.
 */
export function EventsListScreen() {
  useDocumentTitle(content.titles.list)
  return (
    <EventsFrame>
      <EventsListView />
    </EventsFrame>
  )
}

function EventsListView() {
  const reads = useEventReads()
  const subject = getAuthenticatedSubject()
  const signedIn = useEventsAudience() === "signed-in"
  const [scope, setScope] = useState<EventScope>("upcoming")
  const [status, setStatus] = useState<StatusFilter>("ALL")
  const [query, setQuery] = useState("")
  const [announced, setAnnounced] = useState("")
  const [interacted, setInteracted] = useState(false)

  const { query: list, events, totalItems } = useEventList({ scope, status })
  const titleRef = useRef<HTMLHeadingElement>(null)
  const stateHeadingRef = useRef<HTMLHeadingElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const countRef = useRef<HTMLParagraphElement>(null)
  const retried = useRef(false)

  // An initial read that failed has no data; a later page or a refresh that
  // failed keeps what is loaded.
  const failure =
    list.isError && events === undefined ? eventReadFailureOf(list.error) : null
  const phase =
    failure === "unavailable"
      ? "unavailable"
      : failure !== null
        ? "failed"
        : reads === undefined || events === undefined
          ? "loading"
          : "ready"
  const hasMore = list.hasNextPage
  const loadedCount = events?.length ?? 0

  const filtered = useMemo(
    () => filterByTitle(events ?? [], query),
    [events, query],
  )
  const trails = useEventTrails(filtered.map(displayTrailId))

  const filteredIds = useMemo(() => filtered.map((event) => event.id), [filtered])
  const markBeforeMore = useFocusAfterMore({
    ids: filteredIds,
    fetching: list.isFetchingNextPage,
    hasMore: list.hasNextPage,
    listRef,
    fallbackRef: countRef,
  })

  const countText =
    events === undefined
      ? null
      : query.trim() !== ""
        ? content.countMatches(filtered.length, loadedCount)
        : hasMore && totalItems !== null
          ? content.countPartial(loadedCount, totalItems)
          : content.count(loadedCount)

  useEffect(() => {
    if (!interacted || countText === null) {
      return
    }
    const timer = window.setTimeout(
      () => setAnnounced(countText),
      COUNT_ANNOUNCE_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [countText, interacted])

  // After Try again: the list takes focus on the title; a failure on its
  // heading (section 7.5).
  useEffect(() => {
    if (!retried.current) {
      return
    }
    if (phase === "ready") {
      retried.current = false
      titleRef.current?.focus({ preventScroll: true })
    } else if (phase === "failed") {
      retried.current = false
      stateHeadingRef.current?.focus({ preventScroll: true })
    }
  }, [phase])

  const touch = () => setInteracted(true)
  const edit = (next: string) => {
    touch()
    setQuery(next)
  }

  const unfiltered = status === "ALL"
  const emptyHeading = !unfiltered
    ? content.empty.filtered
    : scope === "upcoming"
      ? content.empty.heading
      : content.empty.past

  return (
    <>
      <EventsTitleBlock
        title={content.title}
        support={content.support}
        titleRef={titleRef}
        nav="all"
      />

      {phase === "unavailable" ? (
        <EventsState
          heading={content.unavailable.heading}
          headingRef={stateHeadingRef}
          body={content.unavailable.body}
        >
          {signedIn ? (
            <Link to="/events/mine" className="trip-control trip-button events-secondary">
              {content.nav.mine}
            </Link>
          ) : null}
        </EventsState>
      ) : (
        <>
          <div className="events-controls">
            <div className="events-field">
              <label htmlFor="events-search" className="events-label">
                {content.controls.search}
              </label>
              <div className="events-search">
                <Search aria-hidden="true" strokeWidth={2} className="events-search-icon" />
                <input
                  ref={searchRef}
                  id="events-search"
                  type="search"
                  className="trip-control events-input"
                  value={query}
                  autoComplete="off"
                  aria-describedby="events-search-hint"
                  onChange={(event) => edit(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && query !== "") {
                      event.preventDefault()
                      edit("")
                    }
                  }}
                />
                {query !== "" ? (
                  <button
                    type="button"
                    className="trip-control events-clear"
                    aria-label={content.controls.clearSearch}
                    onClick={() => {
                      edit("")
                      searchRef.current?.focus()
                    }}
                  >
                    <X aria-hidden="true" strokeWidth={2} />
                  </button>
                ) : null}
              </div>
              <p id="events-search-hint" className="events-hint">
                {content.controls.searchHint}
              </p>
            </div>

            <fieldset className="events-field events-status">
              <legend className="events-label">{content.controls.scope}</legend>
              <div className="events-pills">
                {SCOPES.map((option) => (
                  <label key={option} className="events-pill">
                    <input
                      type="radio"
                      name="events-scope"
                      className="events-pill-input"
                      checked={scope === option}
                      onChange={() => {
                        touch()
                        setScope(option)
                      }}
                    />
                    <span className="events-pill-text">{SCOPE_LABELS[option]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <fieldset className="events-field events-status">
              <legend className="events-label">{content.controls.status}</legend>
              <div className="events-pills">
                {STATUS_OPTIONS.map((option) => (
                  <label key={option} className="events-pill">
                    <input
                      type="radio"
                      name="events-status"
                      className="events-pill-input"
                      checked={status === option}
                      onChange={() => {
                        touch()
                        setStatus(option)
                      }}
                    />
                    <span className="events-pill-text">{STATUS_LABELS[option]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>

          {phase === "loading" ? (
            <div className="events-list-region" aria-busy="true">
              <p role="status" className="sr-only">
                {content.loading}
              </p>
              <EventRowSkeletons count={5} />
            </div>
          ) : null}

          {phase === "failed" ? (
            <EventsState
              heading={content.failed.heading}
              headingRef={stateHeadingRef}
            >
              <EventsRetryButton
                working={list.isFetching}
                onRetry={() => {
                  retried.current = true
                  void list.refetch()
                }}
              />
            </EventsState>
          ) : null}

          {phase === "ready" && events !== undefined && events.length === 0 ? (
            <EventsState
              heading={emptyHeading}
              headingRef={stateHeadingRef}
              body={unfiltered && scope === "upcoming" ? content.empty.body : undefined}
            >
              {!unfiltered ? (
                <button
                  type="button"
                  className="trip-control trip-button events-secondary"
                  onClick={() => {
                    touch()
                    setStatus("ALL")
                  }}
                >
                  {content.showAll}
                </button>
              ) : null}
            </EventsState>
          ) : null}

          {phase === "ready" && events !== undefined && events.length > 0 ? (
            <>
              <p ref={countRef} tabIndex={-1} className="events-count trip-focus-target">
                {countText}
              </p>
              <p role="status" className="sr-only">
                {announced}
              </p>

              {filtered.length === 0 ? (
                <div className="events-no-match">
                  <p>{content.noMatch}</p>
                  {hasMore ? (
                    <p className="events-no-match-note">{content.noMatchMore}</p>
                  ) : null}
                  <button
                    type="button"
                    className="trip-control trip-button events-secondary"
                    onClick={() => {
                      edit("")
                      searchRef.current?.focus()
                    }}
                  >
                    {content.controls.clearSearch}
                  </button>
                </div>
              ) : (
                <ul ref={listRef} className="event-list">
                  {filtered.map((event) => (
                    <EventRow
                      key={event.id}
                      eventId={event.id}
                      event={event}
                      trail={
                        event.trailId !== null
                          ? trails.get(event.trailId.toLowerCase())
                          : undefined
                      }
                      state={rowStateOf(freshSnapshot(subject, event.id))}
                      mode="list"
                    />
                  ))}
                </ul>
              )}

              {list.isError ? (
                <div className="events-more-failed">
                  <p>
                    {list.isFetchNextPageError
                      ? content.moreFailed
                      : content.refreshFailed}
                  </p>
                  <EventsRetryButton
                    working={list.isFetching}
                    onRetry={() => {
                      if (list.isFetchNextPageError) {
                        markBeforeMore(filteredIds)
                        void list.fetchNextPage()
                      } else {
                        void list.refetch()
                      }
                    }}
                  />
                </div>
              ) : hasMore ? (
                <EventsMoreButton
                  working={list.isFetchingNextPage}
                  label={content.showMore}
                  workingLabel={content.loadingMore}
                  onMore={() => {
                    markBeforeMore(filteredIds)
                    void list.fetchNextPage()
                  }}
                />
              ) : null}
            </>
          ) : null}
        </>
      )}
    </>
  )
}
