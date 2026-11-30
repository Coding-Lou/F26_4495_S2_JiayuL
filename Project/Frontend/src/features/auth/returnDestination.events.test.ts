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

describe("the return destination round trip for a public event page", () => {
  it("saves and takes back exactly one event address, once", async () => {
    const { saveReturnDestination, takeReturnDestination } = await import("./returnDestination")
    saveReturnDestination(`/events/${ID}`)
    expect(takeReturnDestination()).toBe(`/events/${ID}`)
    expect(takeReturnDestination()).toBe("/home")
  })

  it("an edited stored value is validated again on read", async () => {
    const { takeReturnDestination } = await import("./returnDestination")
    window.sessionStorage.setItem(
      "outdoor-trip-companion.return-destination",
      `/events/${ID}/registrations`,
    )
    expect(takeReturnDestination()).toBe("/home")
    window.sessionStorage.setItem(
      "outdoor-trip-companion.return-destination",
      "https://example.com/events",
    )
    expect(takeReturnDestination()).toBe("/home")
  })
})
