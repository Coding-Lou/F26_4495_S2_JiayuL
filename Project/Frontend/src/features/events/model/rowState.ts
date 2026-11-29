import { eventsContent } from "../eventsContent"
import type { RegistrationStatus } from "../types/events"

/** A row's registration words and icon (sections 7.3, 11.3). */
export type RowState = {
  text: string
  icon: "check" | "clock" | "hourglass" | "none"
}

const content = eventsContent

/**
 * Words for an active registration; null for every state a row must say
 * nothing about (not registered, unknown, anything stale) (D13).
 */
export function rowStateOf(status: RegistrationStatus | null): RowState | null {
  switch (status) {
    case "CONFIRMED":
      return { text: content.mine.registered, icon: "check" }
    case "QUEUED":
    case "PENDING":
      return { text: content.mine.processing, icon: "clock" }
    case "REVIEW":
      return { text: content.mine.review, icon: "clock" }
    case "WAITLISTED":
      return { text: content.mine.waitlisted, icon: "hourglass" }
    default:
      return null
  }
}
