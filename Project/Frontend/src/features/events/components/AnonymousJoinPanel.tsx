import { useState } from "react"
import { LoaderCircle } from "lucide-react"
import { Link } from "react-router-dom"
import {
  authBoundaryNoticeText,
  startEventRegistration,
  useAuthBoundaryNotice,
  useAuthControlStates,
} from "@/features/auth/authBoundary"
import { eventsContent } from "../eventsContent"
import { registeredAtCapacity } from "../model/eventFacts"
import { cardStatusOf } from "../model/cardStatus"
import type { GroupEventFacts } from "../types/events"

const content = eventsContent
const panel = content.panel

type AnonymousJoinPanelProps = {
  eventId: string
  /** Null when the event's facts are unavailable (the panel still works). */
  facts: GroupEventFacts | null
  /** The session is still being restored: nothing is offered yet. */
  deciding: boolean
}

/**
 * The registration panel for a visitor without a session (public event
 * page). It makes no status request and no polling, and it never registers
 * anyone: **Join event** only sends the visitor to sign in, with this event's
 * page as the return destination. After signing in they arrive on the same
 * page in the normal signed-in state and press Register themselves.
 *
 * A cancelled, ended, closed, or listed-as-full event says so in the
 * existing words and offers no Join: the backend still decides at
 * registration time, and a visitor can sign in from the header to find out.
 */
export function AnonymousJoinPanel({
  eventId,
  facts,
  deciding,
}: AnonymousJoinPanelProps) {
  const state = useAuthControlStates()["gate-sign-in"]
  const notice = useAuthBoundaryNotice()
  const [attempted, setAttempted] = useState(false)

  const status = facts?.status ?? null
  const chip = facts !== null ? cardStatusOf(facts) : null

  function body() {
    if (deciding) {
      return (
        <div aria-hidden="true">
          <span className="events-bar events-bar-line" />
          <span className="events-bar events-bar-sub" />
        </div>
      )
    }

    if (status === "CANCELLED" || status === "COMPLETED") {
      return (
        <>
          <p className="events-line">
            {status === "CANCELLED" ? content.wasCancelled : content.hasEnded}
          </p>
          <FindOther />
        </>
      )
    }

    if (chip?.kind === "closed") {
      return (
        <>
          <p className="events-line">{panel.closed}</p>
          <p className="events-sub">{panel.closedSub}</p>
          <FindOther />
        </>
      )
    }

    if (facts !== null && registeredAtCapacity(facts)) {
      return (
        <>
          <p className="events-line">{content.join.maybeFull}</p>
          <p className="events-sub">{content.join.maybeFullSub}</p>
          <FindOther />
        </>
      )
    }

    const working = state === "working"
    return (
      <>
        <div className="events-actions">
          <button
            type="button"
            className="trip-control events-primary events-register"
            aria-disabled={state === "default" ? undefined : true}
            onClick={() => {
              if (state !== "default") {
                return
              }
              setAttempted(true)
              startEventRegistration(eventId)
            }}
          >
            {working ? (
              <LoaderCircle
                aria-hidden="true"
                strokeWidth={2}
                className="events-spin"
              />
            ) : null}
            {working ? content.join.working : content.join.button}
          </button>
        </div>
        <p className="events-sub">{content.join.signInLine}</p>
        {attempted && notice?.kind === "F3" ? (
          <p role="alert" className="events-sub">
            {authBoundaryNoticeText(notice)}
          </p>
        ) : null}
      </>
    )
  }

  return (
    <section className="events-panel" aria-labelledby="events-panel-heading">
      <h2 id="events-panel-heading" className="events-panel-heading">
        {panel.heading}
      </h2>
      <div className="events-status-area" aria-busy={deciding}>
        {body()}
      </div>
    </section>
  )
}

function FindOther() {
  return (
    <div className="events-actions">
      <Link to="/events" className="trip-control trip-button events-secondary">
        {content.findOther}
      </Link>
    </div>
  )
}
