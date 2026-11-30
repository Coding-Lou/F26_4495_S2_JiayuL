import { useId } from "react"
import { CircleCheck, Clock, Hourglass } from "lucide-react"
import { Link } from "react-router-dom"
import {
  difficultyLabel,
  formatDistance,
} from "@/features/planning/presentation"
import { trailContent } from "@/features/trails/content"
import { eventReference } from "../eventId"
import { eventsContent } from "../eventsContent"
import type { EventTrail } from "../hooks/useEventTrails"
import {
  formatEventLongDate,
  formatEventShortDate,
  formatEventTime,
} from "../model/eventTime"
import type { RowState } from "../model/rowState"
import { presentationFor } from "../presentation/demoEventPresentation"
import type { EventStatus, GroupEventFacts } from "../types/events"

const content = eventsContent

function StateIcon({ icon }: { icon: RowState["icon"] }) {
  switch (icon) {
    case "check":
      return <CircleCheck aria-hidden="true" strokeWidth={2} data-tone="success" />
    case "clock":
      return <Clock aria-hidden="true" strokeWidth={2} />
    case "hourglass":
      return <Hourglass aria-hidden="true" strokeWidth={2} />
    case "none":
      return null
  }
}

/** "Trail name · difficulty · distance", null parts left out (F9). */
function trailLineOf(trail: EventTrail | undefined): string | null {
  if (trail === undefined) {
    return null
  }
  if (trail.status === "gone") {
    return content.trailUnavailable
  }
  if (trail.status !== "ready") {
    return null
  }
  const parts = [
    trail.trail.name ?? trailContent.unnamed,
    difficultyLabel(trail.trail.difficulty),
    formatDistance(trail.trail.distanceKm),
  ].filter((part): part is string => part !== null)
  return parts.join(" · ")
}

type EventRowProps = {
  eventId: string
  /** Facts, or null when the adapter has none (My events in production). */
  event: GroupEventFacts | null
  /** The trail's state; undefined when the event has no trail. */
  trail: EventTrail | undefined
  state: RowState | null
  /** My events: the state slot is always present and is the main content. */
  mode: "list" | "mine"
  fromMine?: boolean
}

/**
 * One event as a typographic row (spec sections 7.3, 11.3): exactly one link
 * to the event's page, no card. The visible short date is hidden from
 * assistive technology; the name is built from real text nodes.
 */
export function EventRow({
  eventId,
  event,
  trail,
  state,
  mode,
  fromMine = false,
}: EventRowProps) {
  const prefix = useId()
  const id = (part: string) => `${prefix}-${part}`

  const title = event?.title ?? content.untitled
  const shortDate = formatEventShortDate(event?.startsAt ?? null)
  const time = formatEventTime(event?.startsAt ?? null)
  const longDate = formatEventLongDate(event?.startsAt ?? null)
  const hasDate = shortDate !== null
  const seats =
    event !== null && event.capacity !== null && event.registeredCount !== null
      ? content.seats(event.registeredCount, event.capacity)
      : null
  const status: EventStatus | null = event?.status ?? null
  const statusWord =
    status === "CANCELLED" || status === "COMPLETED"
      ? content.rowStatus[status]
      : null
  // A stand-in trail is not this event's trail: its name is never shown, the
  // presentation's place is (and nothing is requested for it).
  const presentation = presentationFor(event?.title ?? null)
  const trailLine =
    presentation?.trailIsStandIn === true
      ? `${presentation.location} · ${presentation.difficulty}`
      : trailLineOf(trail)
  const loadingTrail =
    presentation?.trailIsStandIn !== true && trail?.status === "loading"
  const stateWord = mode === "mine" ? (state?.text ?? content.mine.statusUnavailable) : state?.text ?? null

  const labelled = [
    id("title"),
    hasDate ? id("when") : null,
    seats !== null ? id("seats") : null,
    statusWord !== null ? id("status") : null,
    stateWord !== null ? id("state") : null,
  ].filter((part): part is string => part !== null)

  return (
    <li className="event-item">
      <Link
        to={`/events/${encodeURIComponent(eventId)}`}
        data-event-id={eventId}
        state={fromMine ? { from: "mine" } : undefined}
        className="trip-control event-row"
        data-mode={mode}
        data-dated={hasDate ? "" : undefined}
        aria-labelledby={labelled.join(" ")}
        aria-describedby={trailLine !== null ? id("trail") : undefined}
      >
        {hasDate ? (
          <span className="event-date" aria-hidden="true">
            <span className="event-date-day">{shortDate}</span>
            {time !== null ? <span className="event-date-time">{time}</span> : null}
          </span>
        ) : null}

        <span className="event-main">
          <span id={id("title")} className="event-title">
            {title}
          </span>
          {event === null ? (
            <span className="event-trail">
              {content.reference(eventReference(eventId))}
            </span>
          ) : null}
          {trailLine !== null ? (
            <span id={id("trail")} className="event-trail">
              {trailLine}
            </span>
          ) : loadingTrail ? (
            <span className="events-bar events-bar-trail" aria-hidden="true" />
          ) : null}
        </span>

        <span className="event-end">
          {seats !== null ? (
            <span id={id("seats")} className="event-seats">
              {seats}
            </span>
          ) : null}
          {statusWord !== null ? (
            <span id={id("status")} className="event-status">
              {statusWord}
            </span>
          ) : null}
          {stateWord !== null ? (
            <span
              id={id("state")}
              className="event-state"
              data-unavailable={state === null ? "" : undefined}
            >
              {state !== null ? <StateIcon icon={state.icon} /> : null}
              {stateWord}
            </span>
          ) : null}
        </span>

        {hasDate ? (
          <span id={id("when")} className="sr-only">
            {[longDate, time].filter(Boolean).join(", ")}
          </span>
        ) : null}
      </Link>
    </li>
  )
}

/** Skeleton rows in the exact geometry of a row (section 7.5). */
export function EventRowSkeletons({ count }: { count: number }) {
  return (
    <ul className="event-list" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="event-item">
          <span className="event-row" data-skeleton data-mode="list" data-dated="">
            <span className="event-date">
              <span className="events-bar events-bar-date" />
            </span>
            <span className="event-main">
              <span className="events-bar events-bar-title" />
              <span className="events-bar events-bar-trail" />
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}
