import type { ReactNode, Ref } from "react"
import { LoaderCircle, RotateCw } from "lucide-react"
import { eventsContent } from "../eventsContent"

type EventsStateProps = {
  heading: string
  headingRef?: Ref<HTMLHeadingElement>
  body?: string
  children?: ReactNode
}

/**
 * The centred-column states of the Events screens (sections 7.5, 11.4): a
 * heading that can take focus, one line of body, one action. Not an alert.
 */
export function EventsState({
  heading,
  headingRef,
  body,
  children,
}: EventsStateProps) {
  return (
    <div className="events-state">
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="events-state-heading trip-focus-target"
      >
        {heading}
      </h2>
      {body !== undefined ? <p className="events-state-body">{body}</p> : null}
      {children !== undefined ? (
        <div className="events-state-action">{children}</div>
      ) : null}
    </div>
  )
}

type EventsRetryProps = {
  working: boolean
  onRetry: () => void
  label?: string
  workingLabel?: string
}

/** Try again: secondary, never `disabled`; keeps focus while it works. */
export function EventsRetryButton({
  working,
  onRetry,
  label = eventsContent.failed.retry,
  workingLabel = eventsContent.failed.working,
}: EventsRetryProps) {
  return (
    <button
      type="button"
      className="trip-control trip-button events-secondary"
      aria-disabled={working ? true : undefined}
      onClick={() => {
        if (!working) {
          onRetry()
        }
      }}
    >
      {working ? (
        <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
      ) : (
        <RotateCw aria-hidden="true" strokeWidth={2} />
      )}
      {working ? workingLabel : label}
    </button>
  )
}

type EventsMoreProps = {
  working: boolean
  onMore: () => void
  label: string
  workingLabel: string
}

/**
 * Show more (Stage 2 paging): secondary, never `disabled`, keeps focus while
 * the next page loads.
 */
export function EventsMoreButton({
  working,
  onMore,
  label,
  workingLabel,
}: EventsMoreProps) {
  return (
    <div className="events-more">
      <button
        type="button"
        className="trip-control trip-button events-secondary"
        aria-disabled={working ? true : undefined}
        onClick={() => {
          if (!working) {
            onMore()
          }
        }}
      >
        {working ? (
          <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
        ) : null}
        {working ? workingLabel : label}
      </button>
    </div>
  )
}
