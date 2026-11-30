import { beforeEach, describe, expect, it, vi } from "vitest"
import { authControl, authModule } from "@/test/authMock"
import { installFetch, jsonResponse, problemResponse } from "@/test/http"
import { apiEventReads } from "./apiEventReads"
import { EventNotFound, EventReadsFailed } from "./eventReadErrors"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const ID = "AAAAAAAA-1111-4111-8111-111111111111"
const LOWER = ID.toLowerCase()
const signal = () => new AbortController().signal
const authModuleToken = () => authModule.getAccessToken

const wire = {
  id: LOWER,
  trailId: "bbbbbbbb-2222-4222-8222-222222222222",
  title: "Lakeside walk",
  description: "Bring water.",
  capacity: 20,
  registeredCount: 7,
  startsAt: "2030-03-01T17:00:00Z",
  endsAt: "2030-03-01T20:00:00Z",
  registrationOpensAt: "2030-01-01T17:00:00Z",
  registrationClosesAt: "2030-03-01T16:00:00Z",
  status: "OPEN",
  createdAt: "2029-12-01T00:00:00Z",
}

const envelope = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  items,
  page: 0,
  size: 20,
  totalItems: items.length,
  totalPages: 1,
  ...extra,
})

beforeEach(() => {
  authControl.subject = "subject-1"
  authControl.token = "test-token"
  vi.clearAllMocks()
})

describe("listEvents", () => {
  it("asks for the page, size, scope, and status with GET and no Authorization header (public read)", async () => {
    const { calls } = installFetch(() => jsonResponse(200, envelope([wire])))
    await apiEventReads.listEvents(
      { page: 2, size: 20, scope: "past", status: "COMPLETED" },
      signal(),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("GET")
    expect(calls[0].url).toBe("/api/group-events?page=2&size=20&scope=past&status=COMPLETED")
    expect(calls[0].headers.has("Authorization")).toBe(false)
    expect(calls[0].body).toBeUndefined()
  })

  it("sends no status when none is asked", async () => {
    const { calls } = installFetch(() => jsonResponse(200, envelope([])))
    await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    expect(calls[0].url).toBe("/api/group-events?page=0&size=20&scope=upcoming")
  })

  it("reads the page and each event's facts, without the fields the UI never uses", async () => {
    installFetch(() => jsonResponse(200, envelope([wire], { totalItems: 41, totalPages: 3 })))
    const page = await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    expect(page).toMatchObject({ page: 0, size: 20, totalItems: 41, totalPages: 3 })
    expect(page.items).toEqual([
      {
        id: LOWER,
        title: "Lakeside walk",
        description: "Bring water.",
        trailId: "bbbbbbbb-2222-4222-8222-222222222222",
        capacity: 20,
        registeredCount: 7,
        startsAt: "2030-03-01T17:00:00Z",
        endsAt: "2030-03-01T20:00:00Z",
        registrationOpensAt: "2030-01-01T17:00:00Z",
        registrationClosesAt: "2030-03-01T16:00:00Z",
        status: "OPEN",
      },
    ])
  })

  it("leaves a null description and a bad number out instead of guessing", async () => {
    installFetch(() =>
      jsonResponse(
        200,
        envelope([{ ...wire, description: null, capacity: "many", registrationOpensAt: "soon" }]),
      ),
    )
    const [event] = (
      await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    ).items
    expect(event.description).toBeNull()
    expect(event.capacity).toBeNull()
    expect(event.registeredCount).toBeNull()
    expect(event.registrationOpensAt).toBeNull()
  })

  it("drops an item without a usable id, and keeps the others", async () => {
    installFetch(() => jsonResponse(200, envelope([{ ...wire, id: "x" }, wire])))
    const page = await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    expect(page.items).toHaveLength(1)
  })

  it.each([
    ["a server error", () => problemResponse(500, "X"), "service"],
    ["a 503", () => problemResponse(503, "X"), "service"],
    ["a 401", () => new Response(null, { status: 401 }), "session"],
    ["a 403", () => problemResponse(403, "FORBIDDEN"), "forbidden"],
    ["a body that is not a page", () => jsonResponse(200, { items: [] }), "unexpected"],
    ["an array body", () => jsonResponse(200, []), "unexpected"],
    ["an empty body", () => new Response(null, { status: 200 }), "unexpected"],
    [
      "a page with a negative total",
      () => jsonResponse(200, envelope([], { totalItems: -1 })),
      "unexpected",
    ],
  ])("%s is EventReadsFailed, never an empty page", async (_name, answer, reason) => {
    installFetch(answer)
    const error = await apiEventReads
      .listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(EventReadsFailed)
    expect((error as EventReadsFailed).reason).toBe(reason)
  })

  it("a network failure is EventReadsFailed", async () => {
    installFetch(() => Promise.reject(new TypeError("offline")))
    await expect(
      apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal()),
    ).rejects.toBeInstanceOf(EventReadsFailed)
  })

  it("works without a session: it is public, asks for no token, and sends none", async () => {
    authControl.subject = null
    const { calls } = installFetch(() => jsonResponse(200, envelope([wire])))
    const page = await apiEventReads.listEvents(
      { page: 0, size: 20, scope: "upcoming" },
      signal(),
    )
    expect(page.items).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].headers.has("Authorization")).toBe(false)
    // No token was even requested from the session.
    expect(authModuleToken()).not.toHaveBeenCalled()
  })

  it("sends no credentials: the request is made with credentials omitted", async () => {
    const { fake } = installFetch(() => jsonResponse(200, envelope([])))
    await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    expect((fake.mock.calls[0][1] as RequestInit).credentials).toBe("omit")
  })

  it("an aborted read fails without a result", async () => {
    installFetch(() => new Promise<Response>(() => undefined))
    const controller = new AbortController()
    const pending = apiEventReads.listEvents(
      { page: 0, size: 20, scope: "upcoming" },
      controller.signal,
    )
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(EventReadsFailed)
  })
})

describe("getEvent", () => {
  it("reads GET /api/group-events/{id} with the id in lower case", async () => {
    const { calls } = installFetch(() => jsonResponse(200, wire))
    const event = await apiEventReads.getEvent(ID, signal())
    expect(calls[0].method).toBe("GET")
    expect(calls[0].url).toBe(`/api/group-events/${LOWER}`)
    expect(event).toMatchObject({ id: LOWER, title: "Lakeside walk", status: "OPEN" })
  })

  it("is a public read: no Authorization header, none requested, works without a session", async () => {
    authControl.subject = null
    const { calls, fake } = installFetch(() => jsonResponse(200, wire))
    await apiEventReads.getEvent(ID, signal())
    expect(calls[0].headers.has("Authorization")).toBe(false)
    expect((fake.mock.calls[0][1] as RequestInit).credentials).toBe("omit")
    expect(authModuleToken()).not.toHaveBeenCalled()
  })

  it("a full, cancelled, or completed event is still an event", async () => {
    installFetch(() => jsonResponse(200, { ...wire, status: "CANCELLED", registeredCount: 20 }))
    expect(await apiEventReads.getEvent(ID, signal())).toMatchObject({
      status: "CANCELLED",
      registeredCount: 20,
    })
  })

  it("404 EVENT_NOT_FOUND is EventNotFound", async () => {
    installFetch(() => problemResponse(404, "EVENT_NOT_FOUND"))
    await expect(apiEventReads.getEvent(ID, signal())).rejects.toBeInstanceOf(EventNotFound)
  })

  it("a 404 without that code is a failed read, not proof the event is gone", async () => {
    installFetch(() => new Response(null, { status: 404 }))
    await expect(apiEventReads.getEvent(ID, signal())).rejects.toBeInstanceOf(EventReadsFailed)
  })

  it.each([
    ["a 500", () => problemResponse(500, "X")],
    ["a 401", () => new Response(null, { status: 401 })],
    ["a 403", () => problemResponse(403, "FORBIDDEN")],
    ["a body that is not an event", () => jsonResponse(200, { hello: "world" })],
  ])("%s is EventReadsFailed", async (_name, answer) => {
    installFetch(answer)
    await expect(apiEventReads.getEvent(ID, signal())).rejects.toBeInstanceOf(EventReadsFailed)
  })
})

describe("listMyEvents", () => {
  const registration = {
    registrationId: "cccccccc-3333-4333-8333-333333333333",
    eventId: ID,
    eventTitle: "Lakeside walk",
    eventStartsAt: "2030-03-01T17:00:00Z",
    eventEndsAt: "2030-03-01T20:00:00Z",
    eventStatus: "OPEN",
    registrationStatus: "CONFIRMED",
    registeredAt: "2029-12-02T10:00:00Z",
  }

  it("asks GET /api/group-events/registrations/me with page, size, and scope", async () => {
    const { calls } = installFetch(() => jsonResponse(200, envelope([registration])))
    const page = await apiEventReads.listMyEvents({ page: 1, size: 20, scope: "past" }, signal())
    expect(calls[0].method).toBe("GET")
    expect(calls[0].url).toBe("/api/group-events/registrations/me?page=1&size=20&scope=past")
    expect(page.items).toEqual([
      {
        registrationId: "cccccccc-3333-4333-8333-333333333333",
        eventId: LOWER,
        eventTitle: "Lakeside walk",
        eventStartsAt: "2030-03-01T17:00:00Z",
        eventEndsAt: "2030-03-01T20:00:00Z",
        eventStatus: "OPEN",
        registrationStatus: "CONFIRMED",
        registeredAt: "2029-12-02T10:00:00Z",
      },
    ])
  })

  it.each(["CONFIRMED", "PENDING", "REVIEW", "WAITLISTED", "CANCELLED", "FAILED"])(
    "keeps the persisted status %s",
    async (status) => {
      installFetch(() => jsonResponse(200, envelope([{ ...registration, registrationStatus: status }])))
      const page = await apiEventReads.listMyEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
      expect(page.items[0].registrationStatus).toBe(status)
    },
  )

  it("keeps a registration whose status it does not know, with a null status", async () => {
    installFetch(() => jsonResponse(200, envelope([{ ...registration, registrationStatus: "SOMETHING" }])))
    const page = await apiEventReads.listMyEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    expect(page.items).toHaveLength(1)
    expect(page.items[0].registrationStatus).toBeNull()
  })

  it.each([
    ["a 401", () => new Response(null, { status: 401 }), "session"],
    ["a 403", () => problemResponse(403, "FORBIDDEN"), "forbidden"],
    ["a 500", () => problemResponse(500, "X"), "service"],
    ["a malformed page", () => jsonResponse(200, "nope"), "unexpected"],
  ])("%s is EventReadsFailed", async (_name, answer, reason) => {
    installFetch(answer)
    const error = await apiEventReads
      .listMyEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(EventReadsFailed)
    expect((error as EventReadsFailed).reason).toBe(reason)
  })
})

describe("what the adapter never does", () => {
  it("never sends anything but GET, and never the create endpoint", async () => {
    const { calls } = installFetch(() => jsonResponse(200, envelope([])))
    await apiEventReads.listEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    await apiEventReads.listMyEvents({ page: 0, size: 20, scope: "upcoming" }, signal())
    installFetch(() => jsonResponse(200, wire))
    await apiEventReads.getEvent(ID, signal())
    expect(calls.every((call) => call.method === "GET")).toBe(true)
  })
})
