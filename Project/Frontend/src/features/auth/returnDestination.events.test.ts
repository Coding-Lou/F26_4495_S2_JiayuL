import { describe, expect, it } from "vitest"
import { isProtectedPath } from "./returnDestination"

const ID = "aaaaaaaa-1111-4111-8111-111111111111"

describe("the return destination for Group Events", () => {
  it.each(["/events", "/events/mine", `/events/${ID}`, `/events/${ID.toUpperCase()}`])(
    "accepts %s",
    (path) => {
      expect(isProtectedPath(path)).toBe(true)
    },
  )

  it.each([
    "/events/",
    "/events/other",
    "/events/mine/extra",
    `/events/${ID}/registrations`,
    `/events/${ID}?x=1`,
    "//events",
    "/event",
  ])("rejects %s", (path) => {
    expect(isProtectedPath(path)).toBe(false)
  })
})
