import { beforeEach, describe, expect, it, vi } from "vitest"
import { takeReturnDestination } from "./returnDestination"

const session = vi.hoisted(() => ({
  status: "unauthenticated" as string,
  begin: vi.fn(async () => undefined),
}))

vi.mock("./authSession", () => ({
  beginAuthentication: session.begin,
  getAuthSnapshot: () => ({ status: session.status }),
}))
vi.mock("./useAuth", () => ({ useAuth: () => ({ status: session.status }) }))
vi.mock("./authNotices", () => ({}))

const { startEventRegistration } = await import("./authBoundary")

const ID = "AAAAAAAA-1111-4111-8111-111111111111"

beforeEach(() => {
  session.status = "unauthenticated"
  session.begin.mockClear()
  window.sessionStorage.clear()
})

describe("startEventRegistration", () => {
  it("keeps exactly /events/<uuid> as the return destination and starts sign-in", () => {
    startEventRegistration(ID)
    expect(session.begin).toHaveBeenCalledWith("gate-sign-in")
    expect(takeReturnDestination()).toBe(`/events/${ID.toLowerCase()}`)
    // Used once.
    expect(takeReturnDestination()).toBe("/home")
  })

  it("saves nothing for a value that is not an event id, so the default destination applies", () => {
    startEventRegistration("../plans")
    startEventRegistration("mine")
    expect(takeReturnDestination()).toBe("/home")
  })

  it("ignores a second press while the browser is already leaving", () => {
    session.status = "redirecting"
    startEventRegistration(ID)
    expect(session.begin).not.toHaveBeenCalled()
    expect(takeReturnDestination()).toBe("/home")
  })
})
