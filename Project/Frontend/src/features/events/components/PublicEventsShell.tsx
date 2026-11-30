import type { MouseEvent, PropsWithChildren } from "react"
import { useMatch, useNavigate } from "react-router-dom"
import { PublicHeader } from "@/features/discover/components/PublicHeader"
import { cn } from "@/lib/utils"
import "@/features/discover/discover.css"

function isPlainClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  )
}

/**
 * The frame of a public Events page for a visitor without a session: the
 * public header of the homepage (brand, Discover, Events, Sign in) over the
 * same `ink` base the signed-in shell has. The header's links stay in the
 * single-page application; Sign in goes straight to the login page, as it
 * does on the homepage, and saves no destination.
 *
 * Nothing here is personal: no Plans, Gear, Memories, My events, or identity.
 */
export function PublicEventsShell({
  className,
  children,
}: PropsWithChildren<{ className?: string }>) {
  const navigate = useNavigate()
  const onEventsList = useMatch({ path: "/events", end: true }) !== null

  const go = (to: { pathname: string; hash?: string }) =>
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!isPlainClick(event)) {
        return
      }
      event.preventDefault()
      void navigate(to)
    }

  return (
    <div className={cn("trip", className)} data-audience="public">
      <PublicHeader
        discoverHref="/#discover"
        onBrand={go({ pathname: "/" })}
        onDiscover={go({ pathname: "/", hash: "#discover" })}
        eventsCurrent={onEventsList}
      />
      <main className="trip-main events-public-main">{children}</main>
    </div>
  )
}
