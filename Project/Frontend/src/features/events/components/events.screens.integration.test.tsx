import { screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { authControl } from "@/test/authMock"
import {
  deferred,
  installFetch,
  jsonResponse,
  problemResponse,
  registrationCalls,
  type Call,
} from "@/test/http"
import { endRegistrationSessions } from "../state/registrationStore"
import { EVENT_SESSION_KEY, readEventIds } from "../storage/eventSession"
import { renderEvents } from "@/test/renderEvents"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-${String(n).repeat(12)}`

const status = (value: string) =>
  jsonResponse(200, { status: value, registration: null })

function store(...ids: string[]) {
  window.sessionStorage.setItem(
    EVENT_SESSION_KEY,
    JSON.stringify({ v: 1, owner: "subject-1", ids }),
  )
}

/** The wire shape of one event (`GroupEventSummary`). */
function eventJson(n: number, overrides: Record<string, unknown> = {}) {
  return {
    id: id(n),
    trailId: null,
    title: `Event ${n}`,
    description: null,
    capacity: 20,
    registeredCount: n,
    startsAt: "2030-03-0" + Math.min(n, 9) + "T17:00:00Z",
    endsAt: "2030-03-0" + Math.min(n, 9) + "T20:00:00Z",
    registrationOpensAt: "2030-01-01T17:00:00Z",
    registrationClosesAt: "2030-03-01T17:00:00Z",
    status: "OPEN",
    createdAt: "2029-12-01T00:00:00Z",
    ...overrides,
  }
}

function pageJson(
  items: unknown[],
  { page = 0, totalPages = 1, totalItems = items.length } = {},
) {
  return jsonResponse(200, { items, page, size: 20, totalItems, totalPages })
}

/** The wire shape of one persisted registration. */
function registrationJson(n: number, overrides: Record<string, unknown> = {}) {
  return {
    registrationId: `00000000-2222-4222-8222-00000000000${n}`,
    eventId: id(n),
    eventTitle: `Event ${n}`,
    eventStartsAt: "2030-03-01T17:00:00Z",
    eventEndsAt: "2030-03-01T20:00:00Z",
    eventStatus: "OPEN",
    registrationStatus: "CONFIRMED",
    registeredAt: "2029-12-02T10:00:00Z",
    ...overrides,
  }
}

const LIST = /^\/api\/group-events\?/
const MINE = /^\/api\/group-events\/registrations\/me\?/

type Backend = {
  list?: (call: Call) => Response | Promise<Response>
  mine?: (call: Call) => Response | Promise<Response>
  /** `GET /api/group-events/{id}` */
  detail?: (call: Call, eventId: string) => Response | Promise<Response>
  /** `GET /api/group-events/{id}/registrations/me`, per event id. */
  status?: Record<string, () => Response | Promise<Response>>
}

/** A scriptable activity-service for the read endpoints and the status reads. */
function backend(script: Backend) {
  return installFetch((call: Call) => {
    if (LIST.test(call.url) && script.list) {
      return script.list(call)
    }
    if (MINE.test(call.url) && script.mine) {
      return script.mine(call)
    }
    const statusMatch = /\/api\/group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
    if (statusMatch !== null) {
      const answer = script.status?.[statusMatch[1]]
      return answer ? answer() : new Response(null, { status: 404 })
    }
    const detailMatch = /^\/api\/group-events\/([^/?]+)$/.exec(call.url)
    if (detailMatch !== null && script.detail) {
      return script.detail(call, detailMatch[1])
    }
    return new Response(null, { status: 404 })
  })
}

const urlOf = (call: Call) => new URL(call.url, "http://localhost")
const listCalls = (calls: readonly Call[]) => calls.filter((call) => LIST.test(call.url))
const mineCalls = (calls: readonly Call[]) => calls.filter((call) => MINE.test(call.url))

beforeEach(() => {
  authControl.subject = "subject-1"
})

afterEach(() => {
  endRegistrationSessions()
})

describe("/events with the API adapter", () => {
  it("loads the first page of upcoming events, 20 at a time, and says what the count is", async () => {
    const { calls } = backend({
      list: () => pageJson([eventJson(1), eventJson(2)]),
    })
    renderEvents("/events")

    expect(await screen.findByText("Event 1")).toBeInTheDocument()
    expect(screen.getByText("Event 2")).toBeInTheDocument()
    expect(screen.getByText("2 events")).toBeInTheDocument()
    // Registered, never a live seats-left figure.
    expect(screen.getByText("1 of 20 registered")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(left|only|hurry|filling|popular|last chance)\b/i)

    expect(listCalls(calls)).toHaveLength(1)
    const url = urlOf(listCalls(calls)[0])
    expect(url.pathname).toBe("/api/group-events")
    expect(url.searchParams.get("page")).toBe("0")
    expect(url.searchParams.get("size")).toBe("20")
    expect(url.searchParams.get("scope")).toBe("upcoming")
    expect(url.searchParams.has("status")).toBe(false)
    // The list is public data: it is read without a token.
    expect(listCalls(calls)[0].headers.has("Authorization")).toBe(false)
    // No fixtures, no development label, no create.
    expect(screen.queryByText(/Development sample data/)).not.toBeInTheDocument()
    expect(calls.some((call) => call.method !== "GET")).toBe(false)
  })

  it("shows a loading state, then the list", async () => {
    const held = deferred<Response>()
    backend({ list: () => held.promise })
    renderEvents("/events")

    expect(await screen.findByText("Loading events…")).toBeInTheDocument()
    // The filters stay; the list region is busy.
    expect(screen.getByRole("searchbox", { name: "Search events" })).toBeInTheDocument()
    expect(screen.queryByText(/\b0 events\b/)).not.toBeInTheDocument()
    held.resolve(pageJson([eventJson(1)]))
    expect(await screen.findByText("Event 1")).toBeInTheDocument()
  })

  it("pages with Show more, appending the next page and moving focus to its first row", async () => {
    const user = userEvent.setup()
    const { calls } = backend({
      list: (call) =>
        urlOf(call).searchParams.get("page") === "0"
          ? pageJson([eventJson(1), eventJson(2)], { totalPages: 2, totalItems: 3 })
          : pageJson([eventJson(2), eventJson(3)], { page: 1, totalPages: 2, totalItems: 3 }),
    })
    renderEvents("/events")

    expect(await screen.findByText("Showing 2 of 3 events")).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Show more events" }))

    expect(await screen.findByText("Event 3")).toBeInTheDocument()
    // The repeated event of an overlapping page appears once.
    expect(screen.getAllByText("Event 2")).toHaveLength(1)
    expect(screen.getByText("3 events")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Show more events" })).not.toBeInTheDocument()
    expect(urlOf(listCalls(calls)[1]).searchParams.get("page")).toBe("1")
    await waitFor(() =>
      expect(screen.getByRole("link", { name: /Event 3/ })).toHaveFocus(),
    )
  })

  it("keeps what is loaded when the next page fails, and retries just that page", async () => {
    const user = userEvent.setup()
    let failNext = true
    backend({
      list: (call) => {
        if (urlOf(call).searchParams.get("page") === "0") {
          return pageJson([eventJson(1)], { totalPages: 2, totalItems: 2 })
        }
        if (failNext) {
          failNext = false
          return problemResponse(503, "UNAVAILABLE")
        }
        return pageJson([eventJson(2)], { page: 1, totalPages: 2, totalItems: 2 })
      },
    })
    renderEvents("/events")

    await user.click(await screen.findByRole("button", { name: "Show more events" }))
    expect(await screen.findByText("More events couldn't be loaded.")).toBeInTheDocument()
    expect(screen.getByText("Event 1")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Event 2")).toBeInTheDocument()
    expect(screen.queryByText("More events couldn't be loaded.")).not.toBeInTheDocument()
  })

  it("sends the status and scope filters to the server", async () => {
    const user = userEvent.setup()
    const { calls } = backend({ list: () => pageJson([eventJson(1)]) })
    renderEvents("/events")
    await screen.findByText("Event 1")

    await user.click(screen.getByRole("radio", { name: "Cancelled" }))
    await waitFor(() => expect(listCalls(calls)).toHaveLength(2))
    expect(urlOf(listCalls(calls)[1]).searchParams.get("status")).toBe("CANCELLED")
    expect(urlOf(listCalls(calls)[1]).searchParams.get("scope")).toBe("upcoming")

    await user.click(screen.getByRole("radio", { name: "Past" }))
    await waitFor(() => expect(listCalls(calls)).toHaveLength(3))
    expect(urlOf(listCalls(calls)[2]).searchParams.get("scope")).toBe("past")
    expect(urlOf(listCalls(calls)[2]).searchParams.get("status")).toBe("CANCELLED")

    await user.click(screen.getByRole("radio", { name: "All" }))
    await waitFor(() => expect(listCalls(calls)).toHaveLength(4))
    expect(urlOf(listCalls(calls)[3]).searchParams.has("status")).toBe(false)
  })

  it("search filters only the loaded events, instantly, with no request, and says so", async () => {
    const user = userEvent.setup()
    const { calls } = backend({
      list: () =>
        pageJson([eventJson(1, { title: "Lakeside walk" }), eventJson(2, { title: "Ridge hike" })], {
          totalPages: 2,
          totalItems: 5,
        }),
    })
    renderEvents("/events")
    await screen.findByText("Lakeside walk")
    expect(screen.getByText("Searches the events loaded below, not the whole list.")).toBeInTheDocument()

    const before = calls.length
    await user.type(screen.getByRole("searchbox", { name: "Search events" }), "ridge")
    expect(screen.queryByText("Lakeside walk")).not.toBeInTheDocument()
    expect(screen.getByText("1 of 2 loaded events match")).toBeInTheDocument()
    expect(calls.length).toBe(before)

    await user.clear(screen.getByRole("searchbox"))
    await user.type(screen.getByRole("searchbox"), "zzz")
    expect(screen.getByText("No loaded events match your search.")).toBeInTheDocument()
    // More pages exist, so the page says the search has not seen them.
    expect(screen.getByText("Show more events to search further.")).toBeInTheDocument()
    expect(calls.length).toBe(before)
  })

  it("an empty upcoming list is its own state, never an error and never fixtures", async () => {
    backend({ list: () => pageJson([]) })
    renderEvents("/events")
    expect(await screen.findByRole("heading", { name: "No upcoming events yet." })).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByText(/Sample event/)).not.toBeInTheDocument()
  })

  it("an empty filtered list offers Show all events", async () => {
    const user = userEvent.setup()
    backend({
      list: (call) =>
        urlOf(call).searchParams.get("status") === "CANCELLED" ? pageJson([]) : pageJson([eventJson(1)]),
    })
    renderEvents("/events")
    await screen.findByText("Event 1")
    await user.click(screen.getByRole("radio", { name: "Cancelled" }))
    expect(await screen.findByRole("heading", { name: "No events match these filters." })).toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: "Show all events" }))
    expect(await screen.findByText("Event 1")).toBeInTheDocument()
  })

  it.each([
    ["a server error", () => problemResponse(500, "INTERNAL")],
    ["401", () => new Response(null, { status: 401 })],
    ["403", () => problemResponse(403, "FORBIDDEN")],
    ["a page that is not a page", () => jsonResponse(200, { items: "nope" })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
  ])("%s is an error state with Try again, never an empty list or fixtures", async (_name, answer) => {
    const user = userEvent.setup()
    let ok = false
    backend({ list: () => (ok ? pageJson([eventJson(1)]) : answer()) })
    renderEvents("/events")

    expect(await screen.findByRole("heading", { name: "Events couldn't be loaded." })).toBeInTheDocument()
    expect(screen.queryByText("No upcoming events yet.")).not.toBeInTheDocument()
    expect(screen.queryByText(/\b0 events\b/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Sample event/)).not.toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()

    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Event 1")).toBeInTheDocument()
  })

  it("marks All events as the current page in the in-page navigation", async () => {
    backend({ list: () => pageJson([]) })
    renderEvents("/events")
    const nav = await screen.findByRole("navigation", { name: "Events" })
    expect(within(nav).getByRole("link", { name: "All events" })).toHaveAttribute("aria-current", "page")
    expect(within(nav).getByRole("link", { name: "My events" })).not.toHaveAttribute("aria-current")
  })

  it("drops an event without a usable id and keeps the rest", async () => {
    backend({
      list: () => pageJson([{ ...eventJson(1), id: "nope" }, eventJson(2)]),
    })
    renderEvents("/events")
    expect(await screen.findByText("Event 2")).toBeInTheDocument()
    expect(screen.queryByText("Event 1")).not.toBeInTheDocument()
  })
})

describe("the event page with the API adapter", () => {
  it("shows the facts, the registration window as information, and a count that is not live", async () => {
    backend({
      detail: () => jsonResponse(200, eventJson(1, { title: "Lakeside walk", description: "Bring water." })),
      status: { [id(1)]: () => status("NOT_REGISTERED") },
    })
    renderEvents(`/events/${id(1)}`)

    expect(await screen.findByRole("heading", { level: 1, name: "Lakeside walk" })).toBeInTheDocument()
    expect(screen.getByText("1 of 20 registered")).toBeInTheDocument()
    expect(screen.getByText("This count can be a little behind.")).toBeInTheDocument()
    expect(screen.getByText(/^Opens /)).toBeInTheDocument()
    expect(screen.getByText(/^Closes /)).toBeInTheDocument()
    expect(screen.getByText("Bring water.")).toBeInTheDocument()
    // The window never removes Register: the server decides.
    expect(await screen.findByRole("button", { name: "Register for this event" })).toBeInTheDocument()
  })

  it("a full event still offers Register, with an honest hint", async () => {
    backend({
      detail: () => jsonResponse(200, eventJson(1, { capacity: 8, registeredCount: 8 })),
      status: { [id(1)]: () => status("NOT_REGISTERED") },
    })
    renderEvents(`/events/${id(1)}`)
    expect(await screen.findByText("8 of 8 registered")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Register for this event" })).toBeInTheDocument()
    expect(screen.getByText(/This event may be full/)).toBeInTheDocument()
  })

  it("a cancelled event replaces Register with a neutral line", async () => {
    backend({
      detail: () => jsonResponse(200, eventJson(1, { status: "CANCELLED" })),
      status: { [id(1)]: () => status("NOT_REGISTERED") },
    })
    renderEvents(`/events/${id(1)}`)
    await screen.findAllByText("This event was cancelled.")
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find other events" })).toHaveAttribute("href", "/events")
  })

  it("a 404 EVENT_NOT_FOUND on the event is the not-available page", async () => {
    backend({
      detail: () => problemResponse(404, "EVENT_NOT_FOUND"),
      status: { [id(1)]: () => status("NOT_REGISTERED") },
    })
    renderEvents(`/events/${id(1)}`)
    expect(await screen.findByRole("heading", { name: "This event isn't available." })).toBeInTheDocument()
  })

  it("a failed facts read offers Try again and leaves the registration panel alone", async () => {
    const user = userEvent.setup()
    let ok = false
    const { calls } = backend({
      detail: () => (ok ? jsonResponse(200, eventJson(1, { title: "Lakeside walk" })) : problemResponse(500, "X")),
      status: { [id(1)]: () => status("NOT_REGISTERED") },
    })
    renderEvents(`/events/${id(1)}`)
    expect(await screen.findByText("Event details couldn't be loaded.")).toBeInTheDocument()
    const reads = registrationCalls(calls).reads.length
    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByRole("heading", { level: 1, name: "Lakeside walk" })).toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(reads)
  })
})

describe("/events/mine with the API adapter", () => {
  it("lists the persisted registrations a page at a time, from the API, with their real state", async () => {
    const { calls } = backend({
      mine: () =>
        pageJson([
          registrationJson(1),
          registrationJson(2, { registrationStatus: "REVIEW" }),
          registrationJson(3, { registrationStatus: "WAITLISTED" }),
        ]),
    })
    renderEvents("/events/mine")

    expect(await screen.findByText("Registered")).toBeInTheDocument()
    expect(screen.getByText("Under review")).toBeInTheDocument()
    expect(screen.getByText("On the waitlist")).toBeInTheDocument()
    expect(screen.getByText("Event 1")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(3)

    expect(mineCalls(calls)).toHaveLength(1)
    const url = urlOf(mineCalls(calls)[0])
    expect(url.pathname).toBe("/api/group-events/registrations/me")
    expect(url.searchParams.get("page")).toBe("0")
    expect(url.searchParams.get("size")).toBe("20")
    expect(url.searchParams.get("scope")).toBe("upcoming")
    // No session ids, so no per-event read at all.
    expect(registrationCalls(calls).reads).toHaveLength(0)
    // The old session-only limitation is not claimed.
    expect(screen.queryByText(/earlier session can't be listed yet/)).not.toBeInTheDocument()
  })

  it("shows cancelled and not-completed registrations in neutral words, and the active one when an event has several", async () => {
    backend({
      mine: () =>
        pageJson([
          registrationJson(1, { registrationStatus: "CANCELLED" }),
          registrationJson(2, { registrationStatus: "FAILED" }),
          registrationJson(3, { registrationStatus: "CANCELLED", registeredAt: "2029-12-01T00:00:00Z" }),
          registrationJson(3, { registrationStatus: "CONFIRMED", registeredAt: "2029-12-05T00:00:00Z" }),
        ]),
    })
    renderEvents("/events/mine")
    expect(await screen.findByText("Registration cancelled")).toBeInTheDocument()
    expect(screen.getByText("Not completed")).toBeInTheDocument()
    expect(screen.getByText("Registered")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(3)
  })

  it("merges a queued request from this session with the persisted list; the persisted record wins", async () => {
    store(id(1), id(2), id(3))
    const { calls } = backend({
      mine: () => pageJson([registrationJson(1)]),
      status: {
        [id(2)]: () => status("QUEUED"),
        [id(3)]: () => status("NOT_REGISTERED"),
      },
      detail: () => problemResponse(404, "NOPE"),
    })
    renderEvents("/events/mine")

    expect(await screen.findByText("Being processed")).toBeInTheDocument()
    expect(screen.getByText("Registered")).toBeInTheDocument()
    const rows = screen.getAllByRole("listitem")
    expect(rows).toHaveLength(2)
    // The queued session request comes first, with the fallback title.
    expect(within(rows[0]).getByText("Group event")).toBeInTheDocument()
    expect(within(rows[0]).getByText("Event reference 22222222")).toBeInTheDocument()
    expect(within(rows[1]).getByText("Event 1")).toBeInTheDocument()

    // Only ids the page does not already show are read, and never twice.
    const readIds = registrationCalls(calls).reads.map((call) => call.url.split("/")[3])
    expect(readIds.sort()).toEqual([id(2), id(3)].sort())
  })

  it("never reads more than the 20 stored ids, three at a time, in list order", async () => {
    const ids = Array.from({ length: 5 }, (_, index) => id(index + 1))
    store(...ids)
    let running = 0
    let peak = 0
    const order: string[] = []
    const held: Array<() => void> = []
    installFetch(async (call) => {
      if (MINE.test(call.url)) {
        return pageJson([])
      }
      const match = /group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
      if (match === null) {
        return new Response(null, { status: 404 })
      }
      order.push(match[1])
      running += 1
      peak = Math.max(peak, running)
      const gate = deferred<void>()
      held.push(() => gate.resolve())
      await gate.promise
      running -= 1
      return status("QUEUED")
    })
    renderEvents("/events/mine")

    await waitFor(() => expect(order).toHaveLength(3))
    expect(peak).toBe(3)
    expect(order).toEqual(ids.slice(0, 3))
    held.shift()?.()
    await waitFor(() => expect(order).toHaveLength(4))
    expect(peak).toBe(3)
    for (const release of held.splice(0)) release()
    await waitFor(() => expect(order).toHaveLength(5))
    for (const release of held.splice(0)) release()
    await waitFor(() => expect(screen.getAllByText("Being processed")).toHaveLength(5))
  })

  it("a stored event that could not be read is 'Status unavailable', with a partial notice, never hidden", async () => {
    store(id(2))
    backend({
      mine: () => pageJson([registrationJson(1)]),
      status: { [id(2)]: () => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE") },
    })
    renderEvents("/events/mine")
    expect(await screen.findByText("Status unavailable")).toBeInTheDocument()
    expect(screen.getByText("Registered")).toBeInTheDocument()
    expect(screen.getByText("Some registrations couldn't be checked.")).toBeInTheDocument()
  })

  it("when nothing is listed and every stored read failed, it is never the empty state; Try again re-reads", async () => {
    store(id(1))
    let ok = false
    const { calls } = backend({
      mine: () => pageJson([]),
      status: {
        [id(1)]: () => (ok ? status("QUEUED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")),
      },
    })
    const user = userEvent.setup()
    renderEvents("/events/mine")

    expect(
      await screen.findByRole("heading", { name: "Your registrations couldn't be checked." }),
    ).toBeInTheDocument()
    expect(screen.queryByText("No registrations to show.")).not.toBeInTheDocument()

    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Being processed")).toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(2)
  })

  it("announces nothing when the registrations list could not be read, never '0 registrations'", async () => {
    backend({ mine: () => problemResponse(503, "SERVICE_UNAVAILABLE") })
    renderEvents("/events/mine")
    expect(
      await screen.findByRole("heading", { name: "Your registrations couldn't be loaded." }),
    ).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 100))
    for (const region of screen.queryAllByRole("status")) {
      expect(region).toBeEmptyDOMElement()
    }
    expect(document.body.textContent).not.toMatch(/\b0 registrations\b/)
  })

  it("announces the count once a list was read", async () => {
    backend({ mine: () => pageJson([registrationJson(1), registrationJson(2)]) })
    renderEvents("/events/mine")
    await screen.findByText("Event 1")
    await waitFor(() =>
      expect(
        screen.getAllByRole("status").some((region) => region.textContent === "2 registrations"),
      ).toBe(true),
    )
  })

  it("an empty list with no session ids is the empty state with a way to find events", async () => {
    const { calls } = backend({ mine: () => pageJson([]) })
    renderEvents("/events/mine")
    expect(await screen.findByRole("heading", { name: "No registrations to show." })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find events" })).toHaveAttribute("href", "/events")
    expect(registrationCalls(calls).reads).toHaveLength(0)
  })

  it("pages with Show more registrations", async () => {
    const user = userEvent.setup()
    const { calls } = backend({
      mine: (call) =>
        urlOf(call).searchParams.get("page") === "0"
          ? pageJson([registrationJson(1)], { totalPages: 2, totalItems: 2 })
          : pageJson([registrationJson(2)], { page: 1, totalPages: 2, totalItems: 2 }),
    })
    renderEvents("/events/mine")
    await user.click(await screen.findByRole("button", { name: "Show more registrations" }))
    expect(await screen.findByText("Event 2")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(2)
    expect(urlOf(mineCalls(calls)[1]).searchParams.get("page")).toBe("1")
    expect(screen.queryByRole("button", { name: "Show more registrations" })).not.toBeInTheDocument()
  })

  it("the Upcoming / Past toggle asks the server for the other scope and hides queued requests there", async () => {
    store(id(2))
    const user = userEvent.setup()
    const { calls } = backend({
      mine: (call) =>
        urlOf(call).searchParams.get("scope") === "past"
          ? pageJson([registrationJson(1, { eventEndsAt: "2020-01-01T20:00:00Z" })])
          : pageJson([]),
      status: { [id(2)]: () => status("QUEUED") },
    })
    renderEvents("/events/mine")
    expect(await screen.findByText("Being processed")).toBeInTheDocument()

    await user.click(screen.getByRole("radio", { name: "Past" }))
    expect(await screen.findByText("Event 1")).toBeInTheDocument()
    expect(screen.queryByText("Being processed")).not.toBeInTheDocument()
    expect(urlOf(mineCalls(calls)[1]).searchParams.get("scope")).toBe("past")
    // The queued id was read once, not again for the other scope.
    expect(registrationCalls(calls).reads).toHaveLength(1)
  })

  it.each([
    ["a server error", () => problemResponse(500, "X")],
    ["401", () => new Response(null, { status: 401 })],
    ["403", () => problemResponse(403, "FORBIDDEN")],
  ])("%s on the list is an error with Try again, not an empty list and not a silent fallback", async (_name, answer) => {
    store(id(2))
    const user = userEvent.setup()
    let ok = false
    backend({
      mine: () => (ok ? pageJson([registrationJson(1)]) : answer()),
      status: { [id(2)]: () => status("QUEUED") },
    })
    renderEvents("/events/mine")
    expect(await screen.findByRole("heading", { name: "Your registrations couldn't be loaded." })).toBeInTheDocument()
    expect(screen.queryByText("No registrations to show.")).not.toBeInTheDocument()
    expect(screen.queryByText("Being processed")).not.toBeInTheDocument()

    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Registered")).toBeInTheDocument()
  })

  it("a 404 on a stored id removes the row and the stored id", async () => {
    store(id(1), id(2))
    backend({
      mine: () => pageJson([]),
      status: {
        [id(1)]: () => problemResponse(404, "EVENT_NOT_FOUND"),
        [id(2)]: () => status("QUEUED"),
      },
    })
    renderEvents("/events/mine")
    expect(await screen.findByText("Being processed")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    await waitFor(() => expect(readEventIds("subject-1")).toEqual([id(2)]))
  })

  it("Check all again reads the list and each stored id once more", async () => {
    store(id(2))
    const user = userEvent.setup()
    const { calls } = backend({
      mine: () => pageJson([registrationJson(1)]),
      status: { [id(2)]: () => status("QUEUED") },
    })
    renderEvents("/events/mine")
    await screen.findByText("Being processed")
    expect(registrationCalls(calls).reads).toHaveLength(1)

    await user.click(screen.getByRole("button", { name: "Check all again" }))
    await waitFor(() => expect(registrationCalls(calls).reads).toHaveLength(2))
    await waitFor(() => expect(mineCalls(calls)).toHaveLength(2))
  })

  it("opens an event from a row with the my-events origin, so Back returns here", async () => {
    const user = userEvent.setup()
    backend({
      mine: () => pageJson([registrationJson(1)]),
      detail: () => jsonResponse(200, eventJson(1)),
      status: { [id(1)]: () => status("CONFIRMED") },
    })
    renderEvents("/events/mine")
    await user.click(await screen.findByRole("link", { name: /Event 1/ }))
    expect(await screen.findByRole("link", { name: "Back to my events" })).toHaveAttribute(
      "href",
      "/events/mine",
    )
  })

  it("ignores another owner's stored list", async () => {
    window.sessionStorage.setItem(
      EVENT_SESSION_KEY,
      JSON.stringify({ v: 1, owner: "someone-else", ids: [id(1)] }),
    )
    const { calls } = backend({ mine: () => pageJson([]) })
    renderEvents("/events/mine")
    expect(await screen.findByRole("heading", { name: "No registrations to show." })).toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(0)
  })
})

describe("/events/mine where the adapter cannot list registrations (fixtures)", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", id(1))
  })

  it("is the session list alone, with its limitation stated", async () => {
    store(id(1), id(2), id(3))
    const { calls } = installFetch((call) => {
      if (call.url === "/api/trails") return jsonResponse(200, [])
      const match = /\/api\/group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
      const answers: Record<string, string> = { [id(1)]: "CONFIRMED", [id(2)]: "NOT_REGISTERED", [id(3)]: "QUEUED" }
      return match !== null && answers[match[1]] !== undefined
        ? status(answers[match[1]])
        : new Response(null, { status: 404 })
    })
    renderEvents("/events/mine")

    expect(await screen.findByText("Registered")).toBeInTheDocument()
    expect(screen.getByText("Being processed")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(2)
    expect(
      screen.getByText(/Registrations made elsewhere or in an earlier session can't be listed yet/),
    ).toBeInTheDocument()
    expect(screen.queryByRole("radio", { name: "Past" })).not.toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(3)
    expect(calls.some((call) => MINE.test(call.url))).toBe(false)
  })
})

describe("/events with fixtures and no sample ids", () => {
  it("is the designed unavailable state: no list, no controls, no alert, no Try again", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", "")
    const { calls } = installFetch(() => new Response(null, { status: 500 }))
    renderEvents("/events")

    expect(
      await screen.findByRole("heading", { level: 2, name: "Event listings aren't available right now." }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Development sample data is on, but no sample event ids are configured/)).toBeInTheDocument()
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument()
    expect(screen.queryByText(/\b0 events\b/)).not.toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })
})

describe("/events with development fixtures", () => {
  const ids = [1, 2, 3, 4, 5, 6].map(id)

  beforeEach(() => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", ids.join(","))
  })

  /** Trail reads and registration reads: the only network the page may use. */
  function network() {
    return installFetch((call) => {
      if (call.url === "/api/trails") {
        return jsonResponse(200, [])
      }
      return new Response(null, { status: 404 })
    })
  }

  it("shows the development label, labelled sample titles, and no registration request", async () => {
    const { calls } = network()
    renderEvents("/events")

    expect(
      await screen.findByText(/Development sample data\. These event details are samples\./),
    ).toBeInTheDocument()
    const rows = await screen.findAllByRole("listitem")
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row).toHaveTextContent(/Sample event:/)
    }
    expect(calls.every((call) => !call.url.includes("group-events"))).toBe(true)
  })

  it("filters by search instantly with no request, and the status pills ask the adapter", async () => {
    const { calls } = network()
    const user = userEvent.setup()
    renderEvents("/events")

    expect(await screen.findByRole("radio", { name: "All" })).toBeChecked()
    expect(screen.getByRole("radio", { name: "Upcoming" })).toBeChecked()
    expect(await screen.findByText(/Viewpoint sunrise/)).toBeInTheDocument()

    const before = calls.length
    await user.type(screen.getByRole("searchbox", { name: "Search events" }), "lakeside")
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    expect(screen.getByText("1 of 5 loaded events match")).toBeInTheDocument()
    expect(calls.length).toBe(before)

    await user.clear(screen.getByRole("searchbox"))
    await user.click(screen.getByRole("radio", { name: "Cancelled" }))
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(1))
    expect(screen.getByText(/Viewpoint sunrise/)).toBeInTheDocument()

    await user.type(screen.getByRole("searchbox"), "zzz")
    expect(screen.getByText("No loaded events match your search.")).toBeInTheDocument()
    // The field's icon button and the no-match action share the name.
    const clears = screen.getAllByRole("button", { name: "Clear search" })
    expect(clears).toHaveLength(2)
    await user.click(clears[1])
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
  })

  it("the Past scope shows the ended sample, the Upcoming scope does not", async () => {
    network()
    const user = userEvent.setup()
    renderEvents("/events")
    await screen.findByText(/Lakeside morning walk/)
    expect(screen.queryByText(/Harbour shoreline walk/)).not.toBeInTheDocument()

    await user.click(screen.getByRole("radio", { name: "Past" }))
    expect(await screen.findByText(/Harbour shoreline walk/)).toBeInTheDocument()
    expect(screen.queryByText(/Lakeside morning walk/)).not.toBeInTheDocument()
  })

  it("registered counts read 'N of M registered' and never any pressure wording", async () => {
    network()
    renderEvents("/events")
    expect(await screen.findByText("5 of 12 registered")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(left|only|hurry|filling|popular|last chance)\b/i)
  })

  it("an event whose registered count reached capacity still offers Register on its page", async () => {
    installFetch((call) => {
      if (call.url === "/api/trails") return jsonResponse(200, [])
      if (call.method === "GET" && call.url.endsWith("/registrations/me")) return status("NOT_REGISTERED")
      return new Response(null, { status: 404 })
    })
    renderEvents(`/events/${ids[2]}`)
    expect(await screen.findByText("8 of 8 registered")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Register for this event" })).toBeInTheDocument()
    expect(screen.getByText(/This event may be full/)).toBeInTheDocument()
  })

  it("a cancelled event replaces Register with a neutral line and a way on", async () => {
    installFetch((call) => {
      if (call.url === "/api/trails") return jsonResponse(200, [])
      if (call.method === "GET" && call.url.endsWith("/registrations/me")) return status("NOT_REGISTERED")
      return new Response(null, { status: 404 })
    })
    renderEvents(`/events/${ids[3]}`)
    await screen.findAllByText("This event was cancelled.")
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find other events" })).toHaveAttribute("href", "/events")
  })

  it("shows the label on the detail page and a registration state from the real service only", async () => {
    installFetch((call) => {
      if (call.url === "/api/trails") return jsonResponse(200, [])
      if (call.method === "GET" && call.url.endsWith("/registrations/me")) return status("CONFIRMED")
      return new Response(null, { status: 404 })
    })
    renderEvents(`/events/${ids[0]}`)
    expect(await screen.findByText("You're registered.")).toBeInTheDocument()
    expect(await screen.findByText(/Development sample data/)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Sample event:/),
    )
  })
})
