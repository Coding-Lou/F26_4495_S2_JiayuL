import { useMemo, useRef, useState, type Ref } from "react"
import { LoaderCircle, RotateCw } from "lucide-react"
import { Link } from "react-router-dom"
import { getAuthenticatedSubject } from "@/features/auth"
import { useDocumentTitle } from "@/lib/useDocumentTitle"
import { eventsContent } from "../eventsContent"
import { useEventFactsMany } from "../hooks/useEventReads"
import { useEventTrails } from "../hooks/useEventTrails"
import { useMyEventReads, type MyEventRead } from "../hooks/useMyEventReads"
import { readEventIds } from "../storage/eventSession"
import { rowStateOf } from "../model/rowState"
import { EventRow, EventRowSkeletons } from "./EventRow"
import { EventsFrame, EventsTitleBlock } from "./EventsFrame"
import { EventsRetryButton, EventsState } from "./EventsStates"

const content = eventsContent

/** One skeleton row per stored id, at most this many (section 11.4). */
const MAX_SKELETONS = 5

/**
 * `/events/mine`: My events (FEATURE-015 section 11, D8, D14). The ids come
 * from the session list; each one's registration is read once from the
 * backend, three at a time. The caption always says what this list is.
 */
export function MyEventsScreen() {
  useDocumentTitle(content.titles.mine)
  return (
    <EventsFrame>
      <MyEventsView />
    </EventsFrame>
  )
}

/** Active registrations, and nothing else, count as "registered for". */
function isShown(read: MyEventRead): boolean {
  switch (read.kind) {
    case "status":
      return read.status !== "NOT_REGISTERED"
    case "failed":
      return true
    case "pending":
    case "gone":
      return false
  }
}

function MyEventsView() {
  const subject = getAuthenticatedSubject()
  // The list as it stood when the page opened; a `404` removes rows below.
  const [ids] = useState(() => readEventIds(subject))
  const { reads, checking, recheckAll } = useMyEventReads(subject, ids)
  const factsById = useEventFactsMany(ids)
  const stateHeadingRef = useRef<HTMLHeadingElement>(null)

  const pending = ids.filter((id) => reads.get(id)?.kind === "pending")
  const visibleIds = ids.filter((id) => {
    const read = reads.get(id)
    return read !== undefined && isShown(read)
  })
  const failedIds = visibleIds.filter((id) => reads.get(id)?.kind === "failed")
  const settled = pending.length === 0
  const everyReadFailed =
    settled &&
    ids.length > 0 &&
    ids.every((id) => {
      const kind = reads.get(id)?.kind
      return kind === "failed"
    })

  const trails = useEventTrails(
    visibleIds.map((id) => factsById.get(id)?.facts?.trailId ?? null),
  )

  const announcement = useMemo(
    () => (settled && !checking ? content.mine.loaded(visibleIds.length) : ""),
    [settled, checking, visibleIds.length],
  )

  let body
  if (ids.length === 0) {
    body = <EmptyState headingRef={stateHeadingRef} />
  } else if (!settled && visibleIds.length === 0) {
    body = (
      <div className="events-list-region" aria-busy="true">
        <p role="status" className="sr-only">
          {content.mine.checkingAll}
        </p>
        <EventRowSkeletons count={Math.min(ids.length, MAX_SKELETONS)} />
      </div>
    )
  } else if (everyReadFailed) {
    body = (
      <EventsState heading={content.mine.allFailed} headingRef={stateHeadingRef}>
        <EventsRetryButton working={checking} onRetry={recheckAll} />
      </EventsState>
    )
  } else if (settled && visibleIds.length === 0) {
    body = <EmptyState headingRef={stateHeadingRef} />
  } else {
    body = (
      <>
        {settled && failedIds.length > 0 ? (
          <p className="events-partial">{content.mine.partial}</p>
        ) : null}
        <ul className="event-list" aria-busy={!settled}>
          {visibleIds.map((id) => {
            const read = reads.get(id)
            const facts = factsById.get(id)?.facts ?? null
            return (
              <EventRow
                key={id}
                eventId={id}
                event={facts}
                trail={
                  facts?.trailId != null
                    ? trails.get(facts.trailId.toLowerCase())
                    : undefined
                }
                state={
                  read?.kind === "status" ? rowStateOf(read.status) : null
                }
                mode="mine"
                fromMine
              />
            )
          })}
        </ul>
        {!settled ? (
          <EventRowSkeletons count={Math.min(pending.length, MAX_SKELETONS)} />
        ) : null}
      </>
    )
  }

  return (
    <>
      <EventsTitleBlock
        title={content.mine.title}
        support={content.mine.support}
        nav="mine"
      />

      <div className="events-caption-row">
        <p className="events-caption">{content.mine.caption}</p>
        {ids.length > 0 ? (
          <button
            type="button"
            className="trip-control events-quiet events-check-all"
            aria-disabled={checking ? true : undefined}
            onClick={() => {
              if (!checking) {
                recheckAll()
              }
            }}
          >
            {checking ? (
              <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
            ) : (
              <RotateCw aria-hidden="true" strokeWidth={2} />
            )}
            {checking ? content.panel.checkingShort : content.mine.checkAll}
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
  headingRef,
}: {
  headingRef: Ref<HTMLHeadingElement>
}) {
  return (
    <EventsState
      heading={content.mine.emptyHeading}
      headingRef={headingRef}
      body={content.mine.emptyBody}
    >
      <Link to="/events" className="trip-control events-primary">
        {content.mine.findEvents}
      </Link>
    </EventsState>
  )
}
