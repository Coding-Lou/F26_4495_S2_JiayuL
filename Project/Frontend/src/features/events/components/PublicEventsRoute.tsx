import { Fragment, type PropsWithChildren } from "react"
import { useAuth } from "@/features/auth"
import { authContent } from "@/features/auth/authContent"
import { AuthWaitingScreen } from "@/features/auth/AuthWaitingScreen"
import {
  AudienceContext,
  type EventsAudience,
} from "../hooks/useEventsAudience"

/**
 * The gate of the two public Events routes (`/events`, `/events/:eventId`).
 * Unlike `ProtectedRoute` it never sends a visitor away and never starts
 * authentication: a signed-out visitor browses with public reads. Only an
 * explicit Join starts sign-in (`startEventRegistration`).
 *
 * The subtree is keyed by whether a session exists, so a restored or ended
 * session rebuilds the screen with the right frame, subject, and queries.
 */
export function PublicEventsRoute({ children }: PropsWithChildren) {
  const { status } = useAuth()

  if (status === "callback-processing") {
    return <AuthWaitingScreen message={authContent.waiting.signingIn} />
  }

  const audience: EventsAudience =
    status === "authenticated" || status === "signing-out"
      ? "signed-in"
      : status === "initializing"
        ? "deciding"
        : "anonymous"

  return (
    <AudienceContext.Provider value={audience}>
      <Fragment key={audience === "signed-in" ? "in" : "out"}>{children}</Fragment>
    </AudienceContext.Provider>
  )
}
