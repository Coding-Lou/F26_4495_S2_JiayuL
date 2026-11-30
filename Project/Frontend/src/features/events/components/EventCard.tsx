import { useId, useState } from "react"
import { ArrowRight, CalendarDays, MapPin, Mountain, Users } from "lucide-react"
import { Link } from "react-router-dom"
import { eventsContent } from "../eventsContent"
import { cardStatusOf } from "../model/cardStatus"
import { formatEventShortDate, formatEventTime } from "../model/eventTime"
import {
  FALLBACK_EVENT_IMAGE,
  presentationFor,
} from "../presentation/demoEventPresentation"
import type { GroupEventFacts } from "../types/events"
import "../eventCard.css"

const content = eventsContent

/** The image's intrinsic ratio (3:2) as attributes, so no layout shift. */
const IMAGE_WIDTH = 600
const IMAGE_HEIGHT = 400
const IMAGE_SIZES = "(min-width: 1200px) 25vw, (min-width: 640px) 50vw, 100vw"

type EventCardProps = {
  event: GroupEventFacts
  /** For tests: the instant the status chip is judged at. */
  now?: number
}

/**
 * One public event as a card (homepage "Upcoming adventures"). The whole card
 * is one link to `/events/<id>`: there is nothing interactive inside it.
 *
 * Only data that exists is shown. The backend event has no location,
 * difficulty, or image, so those come from the frontend presentation map and
 * only for events it knows; any other event gets the generic photograph and
 * no place or difficulty. The count is the persisted registered count (it
 * can lag), never a seats-left figure.
 */
export function EventCard({ event, now }: EventCardProps) {
  const prefix = useId()
  const id = (part: string) => `${prefix}-${part}`

  const presentation = presentationFor(event.title)
  // 0: the event's own photo, 1: the generic one, 2: none could be loaded.
  const [stage, setStage] = useState<0 | 1 | 2>(0)
  const ownPhoto = presentation !== undefined && stage === 0

  const title = event.title ?? content.untitled
  const shortDate = formatEventShortDate(event.startsAt)
  const time = formatEventTime(event.startsAt)
  const chip = cardStatusOf(event, now)
  const registered =
    event.capacity !== null && event.registeredCount !== null
      ? content.seats(event.registeredCount, event.capacity)
      : null

  const source = ownPhoto ? presentation : FALLBACK_EVENT_IMAGE
  const described = [
    shortDate !== null ? id("when") : null,
    presentation !== undefined ? id("place") : null,
    registered !== null ? id("registered") : null,
  ].filter((part): part is string => part !== null)

  return (
    <li className="event-card">
      <Link
        to={`/events/${encodeURIComponent(event.id)}`}
        className="trip-control event-card-link"
        data-event-id={event.id}
        aria-labelledby={`${id("title")} ${id("cta")}`}
        aria-describedby={described.length > 0 ? described.join(" ") : undefined}
      >
        <span className="event-card-media">
          {stage < 2 ? (
            <img
              src={source.image600}
              srcSet={`${source.image600} 600w, ${source.image} 1200w`}
              sizes={IMAGE_SIZES}
              width={IMAGE_WIDTH}
              height={IMAGE_HEIGHT}
              alt={ownPhoto ? presentation.alt : ""}
              loading="lazy"
              decoding="async"
              onError={() => setStage((current) => (current === 0 ? 1 : 2))}
              key={stage}
            />
          ) : null}
        </span>

        <span className="event-card-body">
          {chip !== null || presentation !== undefined ? (
            <span className="event-card-tags">
              {chip !== null ? (
                <span className="event-card-chip" data-kind={chip.kind}>
                  {chip.text}
                </span>
              ) : null}
              {presentation !== undefined ? (
                <span className="event-card-chip" data-kind="demo">
                  {content.card.demoTag}
                </span>
              ) : null}
            </span>
          ) : null}

          <span id={id("title")} className="event-card-title">
            {title}
          </span>

          {shortDate !== null ? (
            <span id={id("when")} className="event-card-line">
              <CalendarDays aria-hidden="true" strokeWidth={2} />
              <time dateTime={event.startsAt ?? undefined}>
                {time !== null ? `${shortDate} · ${time}` : shortDate}
              </time>
            </span>
          ) : null}

          {presentation !== undefined ? (
            <span id={id("place")} className="event-card-line">
              <MapPin aria-hidden="true" strokeWidth={2} />
              <span>{presentation.location}</span>
              <Mountain aria-hidden="true" strokeWidth={2} />
              <span>{presentation.difficulty}</span>
            </span>
          ) : null}

          {event.description !== null ? (
            <span className="event-card-description">{event.description}</span>
          ) : null}

          {registered !== null ? (
            <span id={id("registered")} className="event-card-line event-card-count">
              <Users aria-hidden="true" strokeWidth={2} />
              <span>{registered}</span>
            </span>
          ) : null}

          <span id={id("cta")} className="event-card-cta">
            {content.card.view}
            <ArrowRight aria-hidden="true" strokeWidth={2} />
          </span>
        </span>
      </Link>
    </li>
  )
}

/** A static skeleton card in the exact geometry of `EventCard`. */
export function EventCardSkeleton() {
  return (
    <li className="event-card" aria-hidden="true">
      <span className="event-card-link" data-skeleton>
        <span className="event-card-media" />
        <span className="event-card-body">
          <span className="event-card-bar" data-size="chip" />
          <span className="event-card-bar" data-size="title" />
          <span className="event-card-bar" data-size="line" />
          <span className="event-card-bar" data-size="line" />
          <span className="event-card-bar" data-size="text" />
        </span>
      </span>
    </li>
  )
}
