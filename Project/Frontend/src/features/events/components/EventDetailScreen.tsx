import { useEffect, useRef, type Ref } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Link, useLocation, useParams } from "react-router-dom"
import {
  difficultyLabel,
  formatDistance,
} from "@/features/planning/presentation"
import { isSampleTrailSource, trailContent } from "@/features/trails/content"
import { trailDetailLocation } from "@/features/trails/tripRoutes"
import { useDocumentTitle } from "@/lib/useDocumentTitle"
import { eventReference, isEventId, normalizeEventId } from "../eventId"
import { eventsContent } from "../eventsContent"
import {
  eventReadFailureOf,
  useEventFacts,
  useEventReads,
} from "../hooks/useEventReads"
import { useEventTrails, type EventTrail } from "../hooks/useEventTrails"
import { useFocusInside } from "../hooks/useFocusInside"
import { useRefreshCountOnResult } from "../hooks/useRefreshCountOnResult"
import { useRegistration } from "../hooks/useRegistration"
import { registeredAtCapacity } from "../model/eventFacts"
import { formatEventMoment, formatEventWhen } from "../model/eventTime"
import { forgetEventId } from "../storage/eventSession"
import { getAuthenticatedSubject } from "@/features/auth"
import type { GroupEventFacts } from "../types/events"
import { DevLabel, EventsFrame } from "./EventsFrame"
import { EventsRetryButton } from "./EventsStates"
import { presentationFor, displayTrailId } from "../presentation/demoEventPresentation"
import { AnonymousJoinPanel } from "./AnonymousJoinPanel"
import { useEventsAudience } from "../hooks/useEventsAudience"
import { RegistrationPanel } from "./RegistrationPanel"

const content = eventsContent

/**
 * `/events/:eventId`: one event and the registration panel (FEATURE-015
 * section 8). A segment that is not a UUID is "not available" with no
 * request at all, and `mine` never reaches here (a static route outranks it).
 */
export function EventDetailScreen() {
  const { eventId } = useParams()
  if (!isEventId(eventId)) {
    return <EventNotAvailableScreen />
  }
  return <EventDetailView eventId={normalizeEventId(eventId)} />
}

function EventNotAvailableScreen() {
  useDocumentTitle(`${content.notFound.heading}${content.titles.suffix}`)
  return (
    <EventsFrame width="detail" backRow={<BackRow fromMine={false} />}>
      <NotAvailable />
    </EventsFrame>
  )
}

function NotAvailable({ headingRef }: { headingRef?: Ref<HTMLHeadingElement> }) {
  return (
    <div className="events-not-found">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="events-state-heading events-title trip-focus-target"
      >
        {content.notFound.heading}
      </h1>
      <p className="events-state-body">{content.notFound.body}</p>
      <div className="events-state-action">
        <Link to="/events" className="trip-control trip-button events-secondary">
          {content.notFound.find}
        </Link>
      </div>
    </div>
  )
}

function BackRow({ fromMine }: { fromMine: boolean }) {
  return (
    <div className="events-back-row">
      <Link
        to={fromMine ? "/events/mine" : "/events"}
        className="trip-control events-back"
      >
        <ChevronLeft aria-hidden="true" strokeWidth={2} />
        {fromMine ? content.backToMine : content.back}
      </Link>
    </div>
  )
}

function EventDetailView({ eventId }: { eventId: string }) {
  const audience = useEventsAudience()
  const location = useLocation()
  const fromMine =
    typeof location.state === "object" &&
    location.state !== null &&
    (location.state as { from?: unknown }).from === "mine"

  const registration = useRegistration(eventId)
  useRefreshCountOnResult(eventId, registration.model.state.kind)
  const factsQuery = useEventFacts(eventId)
  const reads = useEventReads()
  const facts = factsQuery.data ?? null
  const failure = factsQuery.isError ? eventReadFailureOf(factsQuery.error) : null

  // Only the registration layer says an event does not exist; an adapter
  // that can prove it says so too (section 4.2).
  const notFound =
    registration.model.state.kind === "event-not-found" ||
    failure === "not-found"

  const { rootRef: panelWrap, inside: focusInPanel, handlers } =
    useFocusInside<HTMLDivElement>()
  const notFoundRef = useRef<HTMLHeadingElement>(null)
  const wasNotFound = useRef(false)

  useDocumentTitle(
    notFound
      ? `${content.notFound.heading}${content.titles.suffix}`
      : `${facts?.title ?? content.untitled}${content.titles.suffix}`,
  )

  useEffect(() => {
    if (!notFound || wasNotFound.current) {
      return
    }
    wasNotFound.current = true
    if (failure === "not-found") {
      forgetEventId(getAuthenticatedSubject(), eventId)
    }
    // Focus moves only when the page replaced a focused panel control.
    if (focusInPanel.current) {
      notFoundRef.current?.focus({ preventScroll: true })
    }
  }, [notFound, failure, eventId, focusInPanel])

  const trails = useEventTrails([facts === null ? null : displayTrailId(facts)])

  if (notFound) {
    return (
      <EventsFrame width="detail" backRow={<BackRow fromMine={fromMine} />}>
        <NotAvailable headingRef={notFoundRef} />
      </EventsFrame>
    )
  }

  const factsLoading = reads === undefined || factsQuery.isPending
  const closedStatus = facts?.status ?? null

  return (
    <EventsFrame width="detail" backRow={<BackRow fromMine={fromMine} />}>
      <div className="event-detail">
        <div className="event-header">
          <DevLabel />
          <h1 className="events-title event-heading">
            {factsLoading ? (
              <>
                <span className="sr-only">{content.untitled}</span>
                <span className="events-bar events-bar-heading" aria-hidden="true" />
              </>
            ) : (
              (facts?.title ?? content.untitled)
            )}
          </h1>
          {closedStatus === "CANCELLED" ? (
            <p className="event-status-line">{content.wasCancelled}</p>
          ) : closedStatus === "COMPLETED" ? (
            <p className="event-status-line">{content.hasEnded}</p>
          ) : null}
          <p className="event-reference">
            {content.reference(eventReference(eventId))}
          </p>
          {presentationFor(facts?.title ?? null)?.demo === true ? (
            <p className="event-demo-tag">{content.card.demoTag}</p>
          ) : null}

          {factsLoading ? (
            <div className="event-facts-loading" aria-hidden="true">
              <span className="events-bar events-bar-fact" />
              <span className="events-bar events-bar-fact" />
              <span className="events-bar events-bar-fact" />
            </div>
          ) : facts === null ? (
            <div className="event-unavailable">
              <p>
                {failure === "failed"
                  ? content.factsFailed
                  : content.factsUnavailable}
              </p>
              {failure === "failed" ? (
                <EventsRetryButton
                  working={factsQuery.isFetching}
                  onRetry={() => void factsQuery.refetch()}
                />
              ) : null}
            </div>
          ) : (
            <EventFacts
              facts={facts}
              trail={
                facts.trailId !== null
                  ? trails.get(facts.trailId.toLowerCase())
                  : undefined
              }
            />
          )}
        </div>

        <div
          ref={panelWrap}
          className="event-panel-wrap"
          {...handlers}
        >
          {audience === "signed-in" ? (
            <RegistrationPanel
              registration={registration}
              eventStatus={facts?.status ?? null}
              seatsFull={facts !== null && registeredAtCapacity(facts)}
            />
          ) : (
            <AnonymousJoinPanel
              eventId={eventId}
              facts={facts}
              deciding={audience === "deciding"}
            />
          )}
        </div>

        {facts !== null && facts.description !== null ? (
          <section className="event-about" aria-labelledby="event-about-heading">
            <h2 id="event-about-heading" className="event-about-heading">
              {content.about}
            </h2>
            <p className="event-description">{facts.description}</p>
          </section>
        ) : null}
      </div>
    </EventsFrame>
  )
}

function EventFacts({
  facts,
  trail,
}: {
  facts: GroupEventFacts
  trail: EventTrail | undefined
}) {
  const when = formatEventWhen(facts.startsAt, facts.endsAt)
  const seats =
    facts.capacity !== null && facts.registeredCount !== null
      ? content.seats(facts.registeredCount, facts.capacity)
      : null
  const opens = formatEventMoment(facts.registrationOpensAt)
  const closes = formatEventMoment(facts.registrationClosesAt)
  const presentation = presentationFor(facts.title)
  // A stand-in trail is not this event's trail (see the presentation map).
  const showTrail =
    facts.trailId !== null &&
    presentation?.trailIsStandIn !== true &&
    trail?.status !== "failed"

  if (
    presentation === undefined &&
    when === null &&
    seats === null &&
    opens === null &&
    closes === null &&
    !showTrail
  ) {
    return null
  }

  return (
    <dl className="event-facts">
      {when !== null ? (
        <div className="event-fact">
          <dt>{content.facts.when}</dt>
          <dd>
            <span className="event-fact-main">{when.date}</span>
            {when.time !== null ? (
              <span className="event-fact-main">{when.time}</span>
            ) : null}
          </dd>
        </div>
      ) : null}

      {presentation !== undefined ? (
        <div className="event-fact">
          <dt>{content.location}</dt>
          <dd>
            <span className="event-fact-main">{presentation.location}</span>
            <span className="event-fact-sub">{presentation.difficulty}</span>
          </dd>
        </div>
      ) : null}

      {showTrail && facts.trailId !== null ? (
        <div className="event-fact">
          <dt>{content.facts.trail}</dt>
          <dd>
            <TrailFact trailId={facts.trailId} trail={trail} />
          </dd>
        </div>
      ) : null}

      {seats !== null ? (
        <div className="event-fact">
          <dt>{content.facts.seats}</dt>
          <dd>
            <span className="event-fact-main">{seats}</span>
            <span className="event-fact-sub">{content.countNote}</span>
          </dd>
        </div>
      ) : null}

      {opens !== null || closes !== null ? (
        <div className="event-fact">
          <dt>{content.facts.window}</dt>
          <dd>
            {opens !== null ? (
              <span className="event-fact-main">{content.opens(opens)}</span>
            ) : null}
            {closes !== null ? (
              <span className="event-fact-main">{content.closes(closes)}</span>
            ) : null}
          </dd>
        </div>
      ) : null}
    </dl>
  )
}

function TrailFact({
  trailId,
  trail,
}: {
  trailId: string
  trail: EventTrail | undefined
}) {
  if (trail === undefined || trail.status === "loading") {
    return <span className="events-bar events-bar-fact" aria-hidden="true" />
  }
  if (trail.status === "gone") {
    return <span className="event-fact-main">{content.trailUnavailable}</span>
  }
  if (trail.status === "failed") {
    return null
  }

  const detail = [
    difficultyLabel(trail.trail.difficulty),
    formatDistance(trail.trail.distanceKm),
  ]
    .filter((part): part is string => part !== null)
    .join(" · ")

  return (
    <>
      <span className="event-fact-main">
        {trail.trail.name ?? trailContent.unnamed}
      </span>
      {detail !== "" ? <span className="event-fact-sub">{detail}</span> : null}
      {isSampleTrailSource(trail.trail.source) ? (
        <span className="event-fact-sub">{trailContent.sampleData}</span>
      ) : null}
      <Link
        to={trailDetailLocation(trailId, null)}
        className="trip-control events-link event-trail-link"
      >
        {content.viewTrail}
        <ChevronRight aria-hidden="true" strokeWidth={2} />
      </Link>
    </>
  )
}
