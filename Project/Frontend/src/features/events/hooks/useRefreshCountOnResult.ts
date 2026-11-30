import { useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { getAuthenticatedSubject } from "@/features/auth"
import type { StateKind } from "../model/registrationMachine"

/**
 * States a user's own join or cancel passes through before it settles. A
 * change from one of them to `confirmed` or `not-registered` is the result of
 * something the user did, never of the first read or of Keep (the cancel
 * overlay).
 */
const USER_DRIVEN_FROM: ReadonlySet<StateKind> = new Set([
  "joining",
  "processing",
  "processing-delayed",
  "review",
  "waitlisted",
  "unknown",
  "cancelling",
])

/**
 * The registered count is persisted and can lag. When the user's own
 * registration settles as registered or not registered, the event's facts and
 * the list are read once more so the count next to the result catches up.
 * Once per transition; no polling.
 */
export function useRefreshCountOnResult(eventId: string, kind: StateKind) {
  const queryClient = useQueryClient()
  const previous = useRef(kind)

  useEffect(() => {
    const before = previous.current
    previous.current = kind
    if (
      before === kind ||
      (kind !== "confirmed" && kind !== "not-registered") ||
      !USER_DRIVEN_FROM.has(before)
    ) {
      return
    }
    const subject = getAuthenticatedSubject()
    if (subject === null) {
      return
    }
    void queryClient.invalidateQueries({
      queryKey: ["group-events", "detail", subject, eventId],
    })
    void queryClient.invalidateQueries({
      queryKey: ["group-events", "list", subject],
    })
  }, [kind, eventId, queryClient])
}
