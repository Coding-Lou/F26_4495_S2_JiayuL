import type { PropsWithChildren, ReactNode, Ref } from "react"
import { FlaskConical } from "lucide-react"
import { Link } from "react-router-dom"
import { TripShell } from "@/components/layout/TripShell"
import { useEventReads } from "../hooks/useEventReads"
import { eventsContent } from "../eventsContent"
import "../events.css"

type EventsFrameProps = PropsWithChildren<{
  /** "detail" caps the sheet at 1440 (DS 37.2); lists use the 1600 cap. */
  width?: "collection" | "detail"
  /** The Back row on the `ink` base, above the sheet (detail only). */
  backRow?: ReactNode
}>

/**
 * The shared shell of the three Events screens (FEATURE-015 section 6): the
 * trip shell's solid `ink` base and a `paper` sheet. Scoped by `.events`.
 */
export function EventsFrame({
  width = "collection",
  backRow,
  children,
}: EventsFrameProps) {
  return (
    <TripShell className="events">
      {backRow}
      <div className="events-sheet" data-width={width}>
        {children}
      </div>
    </TripShell>
  )
}

type EventsTitleBlockProps = {
  title: string
  support?: string
  titleRef?: Ref<HTMLHeadingElement>
  /** The in-page navigation, 24 below (list and My events). */
  nav?: "all" | "mine"
}

/** The `h1`, its support line, the development label, and the in-page nav. */
export function EventsTitleBlock({
  title,
  support,
  titleRef,
  nav,
}: EventsTitleBlockProps) {
  return (
    <div className="events-title-block">
      <h1 ref={titleRef} tabIndex={-1} className="events-title trip-focus-target">
        {title}
      </h1>
      {support !== undefined ? <p className="events-support">{support}</p> : null}
      <DevLabel />
      {nav !== undefined ? <EventsNav current={nav} /> : null}
    </div>
  )
}

/**
 * GE19: shown whenever the fixture adapter is active, and only then, because
 * the text exists only on that adapter. Static, not an alert, not
 * dismissible.
 */
export function DevLabel() {
  const notice = useEventReads()?.notice
  if (notice === undefined) {
    return null
  }
  return (
    <p className="events-dev-label">
      <FlaskConical aria-hidden="true" strokeWidth={2} />
      <span>{notice}</span>
    </p>
  )
}

/** GE5: All events and My events, the current one marked as the page. */
export function EventsNav({ current }: { current: "all" | "mine" }) {
  const nav = eventsContent.nav
  return (
    <nav className="events-nav" aria-label={nav.label}>
      <Link
        to="/events"
        className="trip-control events-nav-link"
        aria-current={current === "all" ? "page" : undefined}
      >
        {nav.all}
      </Link>
      <Link
        to="/events/mine"
        className="trip-control events-nav-link"
        aria-current={current === "mine" ? "page" : undefined}
      >
        {nav.mine}
      </Link>
    </nav>
  )
}
