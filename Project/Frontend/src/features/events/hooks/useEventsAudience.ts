import { createContext, useContext } from "react"

/**
 * Who is looking at a public Events page:
 *
 * - `signed-in`: a session exists. The trip shell, the registration panel,
 *   and the user's own reads are available.
 * - `anonymous`: no session. The public frame, and nothing that needs a
 *   token: no status read, no polling, no personal link.
 * - `deciding`: the session is still being restored. Shown like anonymous,
 *   but the registration panel waits (it never offers a sign-in prompt to
 *   someone who may be signed in).
 *
 * The protected `/events/mine` is outside the provider, so it reads the
 * default, `signed-in`.
 */
export type EventsAudience = "signed-in" | "anonymous" | "deciding"

export const AudienceContext = createContext<EventsAudience>("signed-in")

export function useEventsAudience(): EventsAudience {
  return useContext(AudienceContext)
}
