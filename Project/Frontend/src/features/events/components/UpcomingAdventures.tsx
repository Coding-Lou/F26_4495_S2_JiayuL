import { useEffect, useRef } from "react"
import { LoaderCircle, RotateCw } from "lucide-react"
import { Link } from "react-router-dom"
import { eventsContent } from "../eventsContent"
import { useEventList } from "../hooks/useEventReads"
import {
  HOMEPAGE_EVENT_COUNT,
  HOMEPAGE_READ_SIZE,
  teaserEvents,
} from "../model/homepageEvents"
import { EventCard, EventCardSkeleton } from "./EventCard"
import "../eventCard.css"

const content = eventsContent.upcoming

/**
 * The homepage section "Upcoming adventures", between the Hero and Discover.
 * It reads the shared public list (no token, no per-card status request) and
 * shows the first few real events. Its failure is its own: Try again retries
 * only this query, and the Hero and Discover never depend on it.
 */
export function UpcomingAdventures() {
  const { query, events } = useEventList({
    scope: "upcoming",
    status: "OPEN",
    size: HOMEPAGE_READ_SIZE,
  })

  const shown = events === undefined ? undefined : teaserEvents(events)
  const phase =
    shown !== undefined
      ? shown.length === 0
        ? "empty"
        : "ready"
      : query.isError
        ? "failed"
        : "loading"

  const retrying = query.isFetching && phase === "failed"

  // Focus is never lost: Try again keeps focus while it works. When it
  // resolves into cards or an empty state, the button is gone and focus
  // moves to the heading.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const retried = useRef(false)
  useEffect(() => {
    if (retried.current && (phase === "ready" || phase === "empty")) {
      retried.current = false
      headingRef.current?.focus({ preventScroll: true })
    }
  }, [phase])

  // One polite status for the section's state changes; empty when ready.
  const announce =
    phase === "loading"
      ? content.loading
      : phase === "empty"
        ? content.emptyLine
        : phase === "failed"
          ? content.failedLine
          : ""

  return (
    <section className="upcoming" aria-labelledby="upcoming-heading">
      <div className="upcoming-inner">
        <header className="upcoming-header">
          <div className="upcoming-intro">
            <p className="upcoming-eyebrow">{content.eyebrow}</p>
            <h2
              ref={headingRef}
              id="upcoming-heading"
              tabIndex={-1}
              className="upcoming-heading trip-focus-target"
            >
              {content.heading}
            </h2>
            <p className="upcoming-description">{content.description}</p>
          </div>
          <Link to="/events" className="trip-control upcoming-cta">
            {content.viewAll}
          </Link>
        </header>

        <p role="status" className="sr-only">
          {announce}
        </p>

        <div className="upcoming-body" aria-busy={phase === "loading"}>
          {phase === "loading" ? (
            <ul className="upcoming-grid" aria-hidden="true">
              {Array.from({ length: HOMEPAGE_EVENT_COUNT }, (_, index) => (
                <EventCardSkeleton key={index} />
              ))}
            </ul>
          ) : null}

          {phase === "ready" && shown !== undefined ? (
            <ul className="upcoming-grid" aria-label={content.listLabel}>
              {shown.map((event) => (
                <EventCard key={event.id} event={event} />
              ))}
            </ul>
          ) : null}

          {phase === "empty" ? (
            <p className="upcoming-state">{content.emptyLine}</p>
          ) : null}

          {phase === "failed" ? (
            <div className="upcoming-state">
              <p>{content.failedLine}</p>
              <button
                type="button"
                className="trip-control trip-button upcoming-retry"
                aria-disabled={retrying ? true : undefined}
                onClick={() => {
                  if (!retrying) {
                    retried.current = true
                    void query.refetch()
                  }
                }}
              >
                {retrying ? (
                  <LoaderCircle
                    aria-hidden="true"
                    strokeWidth={2}
                    className="upcoming-spin"
                  />
                ) : (
                  <RotateCw aria-hidden="true" strokeWidth={2} />
                )}
                {retrying ? content.retrying : content.retry}
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  )
}
