import { useEffect } from "react"
import {
  registerSessionCleanup,
  useAuth,
  type AuthStatus,
} from "@/features/auth"
import { endEventsSession } from "./state/eventsSession"

/**
 * Group Events state ends with the session (FEATURE-015 section 4.5): the
 * session list of event ids, the registration state holders and their poll
 * loops, and the in-memory snapshots.
 *
 * Sign-out and session expiry are covered by the session's own cleanup hook,
 * which runs at the moment either happens.
 */
registerSessionCleanup(endEventsSession)

/** Every state in which this tab has no session. */
const WITHOUT_SESSION: ReadonlySet<AuthStatus> = new Set<AuthStatus>([
  "unauthenticated",
  "redirecting",
  "callback-processing",
  "callback-failed",
  "session-expired",
  "signed-out",
])

/**
 * The third case, as the planner and loadout boundaries handle it: a startup
 * that finds no session. No cleanup runs then, so the stored list is removed
 * here. It renders nothing and is mounted for every route.
 */
export function EventsSessionBoundary() {
  const { status } = useAuth()

  useEffect(() => {
    if (WITHOUT_SESSION.has(status)) {
      endEventsSession()
    }
  }, [status])

  return null
}
