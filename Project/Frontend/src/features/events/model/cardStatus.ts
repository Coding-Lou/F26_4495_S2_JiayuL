import { eventsContent } from "../eventsContent"
import type { GroupEventFacts } from "../types/events"
import { registeredAtCapacity } from "./eventFacts"

/** The status chip of an event card. */
export type CardStatus = {
  kind: "open" | "full" | "closed" | "cancelled" | "completed" | "not-yet-open"
  text: string
}

function instant(value: string | null): number | null {
  if (value === null) {
    return null
  }
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? null : time
}

/**
 * What the backend's data says about the event, in one word. Each state
 * comes from a field the backend sent: the event status, the registration
 * window, and the persisted registered count against capacity. Nothing is
 * assumed: with no usable status there is no chip. "Full" is the persisted
 * count reaching capacity (it can lag), never a live seat figure, and it
 * never decides whether registering is possible; the backend does that when
 * someone registers.
 */
export function cardStatusOf(
  event: GroupEventFacts,
  now: number = Date.now(),
): CardStatus | null {
  const words = eventsContent.card.status
  if (event.status === "CANCELLED") {
    return { kind: "cancelled", text: words.cancelled }
  }
  if (event.status === "COMPLETED") {
    return { kind: "completed", text: words.completed }
  }
  if (event.status !== "OPEN") {
    return null
  }

  const closes = instant(event.registrationClosesAt)
  if (closes !== null && now > closes) {
    return { kind: "closed", text: words.closed }
  }
  if (registeredAtCapacity(event)) {
    return { kind: "full", text: words.full }
  }
  const opens = instant(event.registrationOpensAt)
  if (opens !== null && now < opens) {
    return { kind: "not-yet-open", text: words.notYetOpen }
  }
  return { kind: "open", text: words.open }
}
