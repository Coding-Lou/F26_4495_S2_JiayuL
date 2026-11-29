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
import {
  effectiveStatusFilter,
  filterEvents,
  MAX_LISTED_EVENTS,
  sortEvents,
  statusOptions,
  type SortOrder,
  type StatusFilter,
} from "../model/eventList"
import { freshSnapshot } from "../state/snapshots"
import { rowStateOf } from "../model/rowState"
import { EventRow, EventRowSkeletons } from "./EventRow"
import { EventsFrame, EventsTitleBlock } from "./EventsFrame"
import { EventsRetryButton, EventsState } from "./EventsStates"

const content = eventsContent

/** The count is announced this long after the user stops changing it. */
const COUNT_ANNOUNCE_DELAY_MS = 400

const STATUS_LABELS: Record<StatusFilter, string> = {
  OPEN: content.controls.open,
  CANCELLED: content.controls.cancelled,
  COMPLETED: content.controls.completed,
  ALL: content.controls.all,
}

/**
 * `/events`: event discovery (FEATURE-015 section 7). With no read API in
 * production the page is the designed limited state, never an empty list.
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
  const list = useEventList()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const stateHeadingRef = useRef<HTMLHeadingElement>(null)
  const retried = useRef(false)

  const failure = list.isError ? eventReadFailureOf(list.error) : null
  const phase =
    failure === "unavailable"
      ? "unavailable"
      : failure !== null
        ? "failed"
        : reads === undefined || list.data === undefined
          ? "loading"
          : list.data.length === 0
            ? "empty"
            : "ready"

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

  return (
    <>
      <EventsTitleBlock
        title={content.title}
        support={content.support}
        titleRef={titleRef}
        nav="all"
      />

      {phase === "loading" ? (
        <div className="events-list-region" aria-busy="true">
          <p role="status" className="sr-only">
            {content.loading}
          </p>
          <EventRowSkeletons count={5} />
        </div>
      ) : null}

      {phase === "unavailable" ? (
        <EventsState
          heading={content.unavailable.heading}
          headingRef={stateHeadingRef}
          body={content.unavailable.body}
        >
          <Link to="/events/mine" className="trip-control trip-button events-secondary">
            {content.nav.mine}
          </Link>
        </EventsState>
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

      {phase === "empty" ? (
        <EventsState
          heading={content.empty.heading}
          headingRef={stateHeadingRef}
          body={content.empty.body}
        />
      ) : null}

      {phase === "ready" && list.data !== undefined ? (
        <EventsReady events={list.data} />
      ) : null}
    </>
  )
}

type EventsReadyProps = {
  events: NonNullable<ReturnType<typeof useEventList>["data"]>
}

function EventsReady({ events }: EventsReadyProps) {
  const [query, setQuery] = useState("")
  const [chosen, setChosen] = useState<StatusFilter | null>(null)
  const [sort, setSort] = useState<SortOrder>("soonest")
  const [announced, setAnnounced] = useState("")
  const [interacted, setInteracted] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)

  const options = statusOptions(events)
  const status = effectiveStatusFilter(events, chosen)
  const filtered = useMemo(
    () => filterEvents(events, query, status),
    [events, query, status],
  )
  const sorted = useMemo(() => sortEvents(filtered, sort), [filtered, sort])
  const shown = sorted.slice(0, MAX_LISTED_EVENTS)
  const trails = useEventTrails(shown.map((event) => event.trailId))
  const subject = getAuthenticatedSubject()

  const countText = content.count(filtered.length)
  useEffect(() => {
    if (!interacted) {
      return
    }
    const timer = window.setTimeout(
      () => setAnnounced(countText),
      COUNT_ANNOUNCE_DELAY_MS,
    )
    return () => window.clearTimeout(timer)
  }, [countText, interacted])

  const edit = (next: string) => {
    setInteracted(true)
    setQuery(next)
  }

  return (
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
        </div>

        {options.length > 0 ? (
          <fieldset className="events-field events-status">
            <legend className="events-label">{content.controls.status}</legend>
            <div className="events-pills">
              {options.map((option) => (
                <label key={option} className="events-pill">
                  <input
                    type="radio"
                    name="events-status"
                    className="events-pill-input"
                    checked={status === option}
                    onChange={() => {
                      setInteracted(true)
                      setChosen(option)
                    }}
                  />
                  <span className="events-pill-text">
                    {STATUS_LABELS[option]}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}

        {filtered.length >= 2 ? (
          <div className="events-field">
            <label htmlFor="events-sort" className="events-label">
              {content.controls.sort}
            </label>
            <select
              id="events-sort"
              className="trip-control events-input events-select"
              value={sort}
              onChange={(event) => setSort(event.target.value as SortOrder)}
            >
              <option value="soonest">{content.controls.soonest}</option>
              <option value="latest">{content.controls.latest}</option>
            </select>
          </div>
        ) : null}
      </div>

      <p className="events-count">{countText}</p>
      <p role="status" className="sr-only">
        {announced}
      </p>

      {shown.length === 0 ? (
        <div className="events-no-match">
          <p>{content.noMatch}</p>
          {query !== "" ? (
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
          ) : (
            <button
              type="button"
              className="trip-control trip-button events-secondary"
              onClick={() => setChosen("ALL")}
            >
              {content.showAll}
            </button>
          )}
        </div>
      ) : (
        <ul className="event-list">
          {shown.map((event) => (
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

      {sorted.length > MAX_LISTED_EVENTS ? (
        <p className="events-capped">
          {content.capped(MAX_LISTED_EVENTS, sorted.length)}
        </p>
      ) : null}
    </>
  )
}
