import { act, screen, waitFor, within } from "@testing-library/react"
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

/** Answers `GET /registrations/me` per event id, from a table. */
function registrations(answers: Record<string, () => Response | Promise<Response>>) {
  return installFetch((call: Call) => {
    const match = /\/api\/group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
    if (match !== null && answers[match[1]] !== undefined) {
      return answers[match[1]]()
    }
    return new Response(null, { status: 404 })
  })
}

beforeEach(() => {
  authControl.subject = "subject-1"
})

afterEach(() => {
  endRegistrationSessions()
})

describe("/events in production (no read API)", () => {
  it("shows the designed limited state: no list, no controls, no alert, no Try again, no request", async () => {
    const { calls } = installFetch(() => new Response(null, { status: 500 }))
    renderEvents("/events")

    expect(
      await screen.findByRole("heading", { level: 2, name: "Event listings aren't available yet." }),
    ).toBeInTheDocument()
    expect(screen.getByText(/open an event from a link and register there/)).toBeInTheDocument()
    const state = screen
      .getByRole("heading", { level: 2 })
      .closest(".events-state") as HTMLElement
    expect(within(state).getByRole("link", { name: "My events" })).toHaveAttribute(
      "href",
      "/events/mine",
    )

    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /try again/i })).not.toBeInTheDocument()
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument()
    expect(screen.queryByRole("list")).not.toBeInTheDocument()
    expect(screen.queryByText(/\b0 events\b/)).not.toBeInTheDocument()
    expect(screen.queryByText(/No events yet/)).not.toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })

  it("marks All events as the current page in the in-page navigation", async () => {
    renderEvents("/events")
    const nav = await screen.findByRole("navigation", { name: "Events" })
    expect(within(nav).getByRole("link", { name: "All events" })).toHaveAttribute("aria-current", "page")
    expect(within(nav).getByRole("link", { name: "My events" })).not.toHaveAttribute("aria-current")
  })

  it("shows no development label", async () => {
    renderEvents("/events")
    await screen.findByRole("heading", { level: 2 })
    expect(screen.queryByText(/Development sample data/)).not.toBeInTheDocument()
  })
})

describe("/events/mine in production", () => {
  it("with no stored ids is the empty state, with no request", async () => {
    const { calls } = installFetch(() => new Response(null, { status: 500 }))
    renderEvents("/events/mine")

    expect(await screen.findByRole("heading", { name: "No registrations to show." })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find events" })).toHaveAttribute("href", "/events")
    expect(calls).toHaveLength(0)
  })

  it("always states its limitation", async () => {
    renderEvents("/events/mine")
    expect(
      await screen.findByText(/Registrations made elsewhere or in an earlier session can't be listed yet/),
    ).toBeInTheDocument()
  })

  it("lists stored events with their real state, fallback titles, and omits not-registered ones", async () => {
    store(id(1), id(2), id(3))
    const { calls } = registrations({
      [id(1)]: () => status("CONFIRMED"),
      [id(2)]: () => status("NOT_REGISTERED"),
      [id(3)]: () => status("QUEUED"),
    })
    renderEvents("/events/mine")

    expect(await screen.findByText("Registered")).toBeInTheDocument()
    expect(screen.getByText("Being processed")).toBeInTheDocument()
    const rows = screen.getAllByRole("listitem")
    expect(rows).toHaveLength(2)
    expect(screen.getAllByText("Group event")).toHaveLength(2)
    expect(screen.getByText("Event reference 11111111")).toBeInTheDocument()
    expect(screen.queryByText("Event reference 22222222")).not.toBeInTheDocument()

    const link = within(rows[0]).getByRole("link")
    expect(link).toHaveAttribute("href", `/events/${id(1)}`)
    expect(link).toHaveAccessibleName(/Group event\s+Registered/)

    // Once on mount, no polling.
    expect(registrationCalls(calls).reads).toHaveLength(3)
    await act(() => new Promise((resolve) => setTimeout(resolve, 1300)))
    expect(registrationCalls(calls).reads).toHaveLength(3)
  })

  it("never omits a row it could not read: 'Status unavailable', and a partial notice", async () => {
    store(id(1), id(2))
    registrations({
      [id(1)]: () => status("CONFIRMED"),
      [id(2)]: () => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"),
    })
    renderEvents("/events/mine")

    expect(await screen.findByText("Status unavailable")).toBeInTheDocument()
    expect(screen.getByText("Registered")).toBeInTheDocument()
    expect(screen.getByText("Some registrations couldn't be checked.")).toBeInTheDocument()
    expect(screen.queryByText("No registrations to show.")).not.toBeInTheDocument()
  })

  it("when every read failed it is never the empty state, and Try again re-reads", async () => {
    store(id(1))
    let ok = false
    const { calls } = registrations({
      [id(1)]: () => (ok ? status("CONFIRMED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")),
    })
    const user = userEvent.setup()
    renderEvents("/events/mine")

    expect(
      await screen.findByRole("heading", { name: "Your registrations couldn't be checked." }),
    ).toBeInTheDocument()
    expect(screen.queryByText("No registrations to show.")).not.toBeInTheDocument()

    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByText("Registered")).toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(2)
  })

  it("is empty when every read succeeded and none is active", async () => {
    store(id(1))
    registrations({ [id(1)]: () => status("NOT_REGISTERED") })
    renderEvents("/events/mine")
    expect(await screen.findByRole("heading", { name: "No registrations to show." })).toBeInTheDocument()
  })

  it("reads at most three at a time, in list order", async () => {
    const ids = [1, 2, 3, 4, 5].map(id)
    store(...ids)
    let running = 0
    let peak = 0
    const order: string[] = []
    const held: Array<() => void> = []
    installFetch(async (call) => {
      const match = /group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
      order.push(match?.[1] ?? "")
      running += 1
      peak = Math.max(peak, running)
      const gate = deferred<void>()
      held.push(() => gate.resolve())
      await gate.promise
      running -= 1
      return status("CONFIRMED")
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
    await waitFor(() => expect(screen.getAllByText("Registered")).toHaveLength(5))
  })

  it("a 404 removes the row and the stored id", async () => {
    store(id(1), id(2))
    registrations({
      [id(1)]: () => problemResponse(404, "EVENT_NOT_FOUND"),
      [id(2)]: () => status("CONFIRMED"),
    })
    renderEvents("/events/mine")
    expect(await screen.findByText("Registered")).toBeInTheDocument()
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    await waitFor(() => expect(readEventIds("subject-1")).toEqual([id(2)]))
  })

  it("Check all again re-reads every id once", async () => {
    store(id(1), id(2))
    const { calls } = registrations({
      [id(1)]: () => status("CONFIRMED"),
      [id(2)]: () => status("REVIEW"),
    })
    const user = userEvent.setup()
    renderEvents("/events/mine")
    await screen.findByText("Under review")
    expect(registrationCalls(calls).reads).toHaveLength(2)

    await user.click(screen.getByRole("button", { name: "Check all again" }))
    await waitFor(() => expect(registrationCalls(calls).reads).toHaveLength(4))
  })

  it("opens an event from a row with the my-events origin, so Back returns here", async () => {
    store(id(1))
    registrations({ [id(1)]: () => status("CONFIRMED") })
    const user = userEvent.setup()
    renderEvents("/events/mine")
    await user.click(await screen.findByRole("link", { name: /Group event\s+Registered/ }))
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
    const { calls } = installFetch(() => status("CONFIRMED"))
    renderEvents("/events/mine")
    expect(await screen.findByRole("heading", { name: "No registrations to show." })).toBeInTheDocument()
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

  it("filters by search instantly, defaults the status to Open, and can show all", async () => {
    const { calls } = network()
    const user = userEvent.setup()
    renderEvents("/events")

    expect(await screen.findByRole("radio", { name: "Open" })).toBeChecked()
    expect(screen.queryByText(/Viewpoint sunrise/)).not.toBeInTheDocument()

    const before = calls.length
    await user.type(screen.getByRole("searchbox", { name: "Search events" }), "lakeside")
    expect(screen.getAllByRole("listitem")).toHaveLength(1)
    expect(screen.getByText("1 event")).toBeInTheDocument()
    expect(calls.length).toBe(before)

    await user.clear(screen.getByRole("searchbox"))
    await user.click(screen.getByRole("radio", { name: "All" }))
    expect(screen.getByText(/Viewpoint sunrise/)).toBeInTheDocument()

    await user.type(screen.getByRole("searchbox"), "zzz")
    expect(screen.getByText("No events match your search.")).toBeInTheDocument()
    // The field's icon button and the no-match action share the name.
    const clears = screen.getAllByRole("button", { name: "Clear search" })
    expect(clears).toHaveLength(2)
    await user.click(clears[1])
    expect(screen.getAllByRole("listitem").length).toBeGreaterThan(1)
  })

  it("sorts soonest first by default and latest first on request", async () => {
    network()
    const user = userEvent.setup()
    renderEvents("/events")
    await user.click(await screen.findByRole("radio", { name: "All" }))

    const titles = () =>
      screen.getAllByRole("listitem").map((row) => row.querySelector(".event-title")?.textContent)
    const soonest = titles()
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Latest first")
    expect(titles()).toEqual([...soonest].reverse())
  })

  it("seats read 'N of M seats taken' and never any pressure wording", async () => {
    network()
    renderEvents("/events")
    expect(await screen.findByText("5 of 12 seats taken")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/\b(left|only|hurry|filling|popular|last chance)\b/i)
  })

  it("an event with every listed seat taken still offers Register on its page", async () => {
    installFetch((call) => {
      if (call.url === "/api/trails") return jsonResponse(200, [])
      if (call.method === "GET" && call.url.endsWith("/registrations/me")) return status("NOT_REGISTERED")
      return new Response(null, { status: 404 })
    })
    renderEvents(`/events/${ids[2]}`)
    expect(await screen.findByText("8 of 8 seats taken")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Register for this event" })).toBeInTheDocument()
    expect(screen.getByText(/All listed seats are taken/)).toBeInTheDocument()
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
