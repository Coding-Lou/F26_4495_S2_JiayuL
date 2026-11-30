import { describe, expect, it } from "vitest"
import type { GroupEventFacts } from "../types/events"
import { cardStatusOf } from "./cardStatus"

const NOW = Date.parse("2030-02-01T00:00:00Z")

function event(overrides: Partial<GroupEventFacts> = {}): GroupEventFacts {
  return {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    title: "Hike",
    description: null,
    trailId: null,
    capacity: 10,
    registeredCount: 3,
    startsAt: "2030-03-01T17:00:00Z",
    endsAt: null,
    registrationOpensAt: "2030-01-01T00:00:00Z",
    registrationClosesAt: "2030-02-28T00:00:00Z",
    status: "OPEN",
    ...overrides,
  }
}

describe("the card status chip", () => {
  it("says Open for an open event inside its window", () => {
    expect(cardStatusOf(event(), NOW)).toEqual({ kind: "open", text: "Open" })
  })

  it("says Registration full only when the persisted count reached capacity", () => {
    expect(cardStatusOf(event({ registeredCount: 10 }), NOW)?.text).toBe(
      "Registration full",
    )
    expect(cardStatusOf(event({ registeredCount: 9 }), NOW)?.kind).toBe("open")
    // Unknown counts are never "full".
    expect(cardStatusOf(event({ capacity: null, registeredCount: null }), NOW)?.kind).toBe(
      "open",
    )
  })

  it("says Registration closed after the window", () => {
    expect(
      cardStatusOf(event({ registrationClosesAt: "2030-01-15T00:00:00Z" }), NOW)?.text,
    ).toBe("Registration closed")
  })

  it("says Opens soon before the window opens", () => {
    expect(
      cardStatusOf(event({ registrationOpensAt: "2030-02-10T00:00:00Z" }), NOW)?.text,
    ).toBe("Opens soon")
  })

  it("Cancelled and Completed come from the event status and win", () => {
    expect(cardStatusOf(event({ status: "CANCELLED", registeredCount: 10 }), NOW)?.text).toBe(
      "Cancelled",
    )
    expect(cardStatusOf(event({ status: "COMPLETED" }), NOW)?.text).toBe("Completed")
  })

  it("has no chip when the backend sent no usable status", () => {
    expect(cardStatusOf(event({ status: null }), NOW)).toBeNull()
  })
})
