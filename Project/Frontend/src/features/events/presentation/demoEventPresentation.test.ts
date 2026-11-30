import { describe, expect, it } from "vitest"
import {
  displayTrailId,
  FALLBACK_EVENT_IMAGE,
  presentationFor,
} from "./demoEventPresentation"

const TRAIL = "bbbbbbbb-2222-4222-8222-222222222222"

describe("the demo event presentation map", () => {
  it.each([
    ["Stawamus Chief Summit Hike", "stawamus-chief", "Squamish, BC", "Challenging", false],
    ["Lynn Canyon Forest Escape", "lynn-canyon", "North Vancouver, BC", "Easy", true],
    ["Burnaby Mountain Sunset Walk", "burnaby-mountain", "Burnaby, BC", "Easy", true],
    ["Buntzen Lake Adventure", "buntzen-lake", "Anmore, BC", "Moderate", true],
    ["Deep Cove Coastal Hike", "deep-cove", "North Vancouver, BC", "Moderate", false],
  ])("%s", (title, slug, location, difficulty, standIn) => {
    const entry = presentationFor(title)
    expect(entry).toMatchObject({
      slug,
      location,
      difficulty,
      demo: true,
      trailIsStandIn: standIn,
      image: `/media/events/${slug}.jpg`,
      image600: `/media/events/${slug}-600.jpg`,
    })
    expect(entry?.alt.length).toBeGreaterThan(10)
  })

  it("matches the exact title only", () => {
    expect(presentationFor("Stawamus Chief Summit Hike ")).toBeUndefined()
    expect(presentationFor("stawamus chief summit hike")).toBeUndefined()
    expect(presentationFor("Some other outing")).toBeUndefined()
    expect(presentationFor(null)).toBeUndefined()
  })

  it("the generic fallback is a local file", () => {
    expect(FALLBACK_EVENT_IMAGE.image).toBe("/media/events/outdoor-fallback.jpg")
    expect(FALLBACK_EVENT_IMAGE.image600).toBe("/media/events/outdoor-fallback-600.jpg")
  })
})

describe("the stand-in trail rule", () => {
  it("hides the trail of an event whose presentation says it is a stand-in", () => {
    for (const title of [
      "Lynn Canyon Forest Escape",
      "Burnaby Mountain Sunset Walk",
      "Buntzen Lake Adventure",
    ]) {
      expect(displayTrailId({ title, trailId: TRAIL })).toBeNull()
    }
  })

  it("keeps the trail of a real match", () => {
    expect(displayTrailId({ title: "Stawamus Chief Summit Hike", trailId: TRAIL })).toBe(TRAIL)
    expect(displayTrailId({ title: "Deep Cove Coastal Hike", trailId: TRAIL })).toBe(TRAIL)
  })

  it("leaves an event without an entry exactly as before", () => {
    expect(displayTrailId({ title: "Some other outing", trailId: TRAIL })).toBe(TRAIL)
    expect(displayTrailId({ title: "Some other outing", trailId: null })).toBeNull()
    expect(displayTrailId({ title: null, trailId: TRAIL })).toBe(TRAIL)
  })
})
