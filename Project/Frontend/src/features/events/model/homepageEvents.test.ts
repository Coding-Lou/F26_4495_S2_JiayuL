import { describe, expect, it } from "vitest"
import type { GroupEventFacts } from "../types/events"
import {
  HOMEPAGE_EVENT_COUNT,
  HOMEPAGE_READ_SIZE,
  isTeaserEvent,
  teaserEvents,
} from "./homepageEvents"

function event(title: string | null, n = 1): GroupEventFacts {
  return {
    id: `aaaaaaaa-1111-4111-8111-${String(n).padStart(12, "0")}`,
    title,
    description: null,
    trailId: null,
    capacity: 10,
    registeredCount: 0,
    startsAt: "2030-03-01T17:00:00Z",
    endsAt: null,
    registrationOpensAt: null,
    registrationClosesAt: null,
    status: "OPEN",
  }
}

describe("the homepage teaser rule", () => {
  it("reads more events than it shows, so test records cannot push real ones out", () => {
    expect(HOMEPAGE_READ_SIZE).toBe(24)
    expect(HOMEPAGE_EVENT_COUNT).toBe(4)
  })

  it.each([
    ["Demo: Sunrise hike", false],
    ["Perf-Lab S03 event 7", false],
    ["Perf-Lab", true],
    ["Demo:no space", true],
    ["demo: lower case", true],
    ["A Demo: in the middle", true],
    ["Buntzen Lake Adventure", true],
  ])("%s -> shown: %s", (title, shown) => {
    expect(isTeaserEvent({ title })).toBe(shown)
  })

  it("an event without a title is not shown", () => {
    expect(isTeaserEvent({ title: null })).toBe(false)
  })

  it("keeps the first four that pass, in the server's order", () => {
    const list = [
      event("Demo: a", 1),
      event("Perf-Lab one", 2),
      event("Demo: b", 3),
      event("Real 1", 4),
      event("Perf-Lab two", 5),
      event("Real 2", 6),
      event("Real 3", 7),
      event("Real 4", 8),
      event("Real 5", 9),
    ]
    expect(teaserEvents(list).map((e) => e.title)).toEqual([
      "Real 1",
      "Real 2",
      "Real 3",
      "Real 4",
    ])
  })

  it("is empty when every record is a test record", () => {
    expect(teaserEvents([event("Demo: a", 1), event("Perf-Lab b", 2)])).toEqual([])
  })
})
