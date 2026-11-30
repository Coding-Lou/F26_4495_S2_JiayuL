import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { authControl, authModule } from "@/test/authMock"
import { deferred, installFetch, jsonResponse, type Call } from "@/test/http"
import { UpcomingAdventures } from "./UpcomingAdventures"

// Mocked network and a stand-in for the identity module only: the request
// layers, the query hooks, and the components are the real ones.
vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-${String(n).repeat(12)}`

function eventJson(n: number, title: string, overrides: Record<string, unknown> = {}) {
  return {
    id: id(n),
    trailId: "bbbbbbbb-2222-4222-8222-222222222222",
    title,
    description: `About ${title}`,
    capacity: 8,
    registeredCount: 3,
    startsAt: "2030-03-02T17:00:00Z",
    endsAt: "2030-03-02T20:00:00Z",
    registrationOpensAt: "2020-01-01T00:00:00Z",
    registrationClosesAt: "2031-03-01T00:00:00Z",
    status: "OPEN",
    createdAt: "2029-12-01T00:00:00Z",
    ...overrides,
  }
}

const page = (items: unknown[]) =>
  jsonResponse(200, { items, page: 0, size: 24, totalItems: items.length, totalPages: 1 })

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <UpcomingAdventures />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const listCalls = (calls: readonly Call[]) =>
  calls.filter((call) => call.url.startsWith("/api/group-events?"))

beforeEach(() => {
  authControl.subject = null
  authControl.status = "unauthenticated"
  vi.clearAllMocks()
})

describe("Upcoming adventures on the homepage", () => {
  it("shows the exact copy and links View all events to /events", async () => {
    installFetch(() => page([eventJson(1, "Buntzen Lake Adventure")]))
    renderSection()

    expect(screen.getByText("EXPLORE TOGETHER")).toBeInTheDocument()
    expect(screen.getByRole("heading", { level: 2, name: "Upcoming adventures" })).toBeInTheDocument()
    expect(
      screen.getByText(
        "Meet fellow outdoor enthusiasts and join curated adventures across British Columbia.",
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "View all events" })).toHaveAttribute("href", "/events")
    await screen.findByText("Buntzen Lake Adventure")
  })

  it("reads the public list once, with no Authorization header, no token, and no status request", async () => {
    const { calls, fake } = installFetch(() =>
      page([
        eventJson(1, "Demo: Seeded example"),
        eventJson(2, "Perf-Lab S01 event 3"),
        eventJson(3, "Stawamus Chief Summit Hike"),
        eventJson(4, "Lynn Canyon Forest Escape"),
        eventJson(5, "Burnaby Mountain Sunset Walk"),
        eventJson(6, "Buntzen Lake Adventure"),
        eventJson(7, "Deep Cove Coastal Hike"),
      ]),
    )
    renderSection()
    await screen.findByText("Stawamus Chief Summit Hike")

    expect(listCalls(calls)).toHaveLength(1)
    const url = new URL(listCalls(calls)[0].url, "http://localhost")
    expect(url.pathname).toBe("/api/group-events")
    expect(url.searchParams.get("scope")).toBe("upcoming")
    expect(url.searchParams.get("status")).toBe("OPEN")
    expect(url.searchParams.get("size")).toBe("24")
    expect(url.searchParams.get("page")).toBe("0")

    expect(calls.every((call) => !call.headers.has("Authorization"))).toBe(true)
    expect((fake.mock.calls[0][1] as RequestInit).credentials).toBe("omit")
    expect(authModule.getAccessToken).not.toHaveBeenCalled()
    // Nothing per card: one request in total, and none for registration status.
    expect(calls).toHaveLength(1)
    expect(calls.some((call) => call.url.includes("/registrations"))).toBe(false)

    // The first four real events, test records left out.
    const cards = within(screen.getByRole("list", { name: "Upcoming adventures" })).getAllByRole("listitem")
    expect(cards).toHaveLength(4)
    expect(screen.queryByText("Demo: Seeded example")).not.toBeInTheDocument()
    expect(screen.queryByText("Perf-Lab S01 event 3")).not.toBeInTheDocument()
    // The fifth real event is beyond the first four.
    expect(screen.queryByText("Deep Cove Coastal Hike")).not.toBeInTheDocument()
    expect(screen.getByText("Buntzen Lake Adventure")).toBeInTheDocument()
  })

  it("shows static skeleton cards while loading, and a polite status", async () => {
    const gate = deferred<Response>()
    installFetch(() => gate.promise)
    const { container } = renderSection()

    expect(screen.getByRole("status")).toHaveTextContent("Loading upcoming adventures…")
    const skeletons = container.querySelectorAll(".event-card[aria-hidden='true']")
    expect(skeletons).toHaveLength(4)
    expect(container.querySelector("[aria-busy='true']")).not.toBeNull()
    expect(screen.queryByRole("link", { name: /View adventure/ })).not.toBeInTheDocument()

    gate.resolve(page([eventJson(1, "Buntzen Lake Adventure")]))
    await screen.findByText("Buntzen Lake Adventure")
    expect(container.querySelectorAll(".event-card[aria-hidden='true']")).toHaveLength(0)
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
  })

  it("shows a designed empty state and keeps View all events available", async () => {
    installFetch(() => page([]))
    const { container } = renderSection()

    await waitFor(() =>
      expect(container.querySelector(".upcoming-state")).toHaveTextContent(
        "No adventures are scheduled right now. Check back soon.",
      ),
    )
    // The same words reach assistive technology once, through the status.
    expect(screen.getByRole("status")).toHaveTextContent(
      "No adventures are scheduled right now. Check back soon.",
    )
    expect(screen.getByRole("link", { name: "View all events" })).toHaveAttribute("href", "/events")
  })

  it("is empty too when only test records exist", async () => {
    installFetch(() => page([eventJson(1, "Demo: x"), eventJson(2, "Perf-Lab y")]))
    const { container } = renderSection()
    await waitFor(() =>
      expect(container.querySelector(".upcoming-state")).toHaveTextContent(
        "No adventures are scheduled right now. Check back soon.",
      ),
    )
  })

  it("an error says so, never shows an empty list, and Try again retries only this query", async () => {
    let attempt = 0
    const { calls } = installFetch(() => {
      attempt += 1
      return attempt === 1
        ? new Response(null, { status: 500 })
        : page([eventJson(1, "Buntzen Lake Adventure")])
    })
    const { container } = renderSection()

    await waitFor(() =>
      expect(container.querySelector(".upcoming-state")).toHaveTextContent(
        "Upcoming adventures couldn't be loaded.",
      ),
    )
    expect(container).not.toHaveTextContent("No adventures are scheduled")
    expect(screen.getByRole("link", { name: "View all events" })).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    await screen.findByText("Buntzen Lake Adventure")
    expect(listCalls(calls)).toHaveLength(2)
    expect(calls).toHaveLength(2)
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument()
  })
})

describe("the event card", () => {
  it("keeps the content hierarchy and shows only data that exists", async () => {
    installFetch(() => page([eventJson(1, "Deep Cove Coastal Hike")]))
    renderSection()

    const link = await screen.findByRole("link", { name: /Deep Cove Coastal Hike/ })
    expect(link).toHaveAttribute("href", `/events/${id(1)}`)
    expect(link).toHaveAccessibleName("Deep Cove Coastal Hike View adventure")

    const text = link.textContent ?? ""
    // title, date + time, place, difficulty, description, count, cta, in order
    const order = [
      "Deep Cove Coastal Hike",
      "North Vancouver, BC",
      "Moderate",
      "About Deep Cove Coastal Hike",
      "3 of 8 registered",
      "View adventure",
    ].map((part) => text.indexOf(part))
    expect(order.every((index) => index >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(within(link).getByText("Open")).toBeInTheDocument()
    expect(within(link).getByText("Demo event")).toBeInTheDocument()
    expect(link.querySelector("time")).toHaveAttribute("datetime", "2030-03-02T17:00:00Z")
    expect(text).not.toMatch(/\b(left|only|hurry|filling)\b/i)

    // The card is one link: nothing interactive inside it.
    expect(within(link).queryAllByRole("link")).toHaveLength(0)
    expect(within(link).queryAllByRole("button")).toHaveLength(0)
  })

  it("serves the 600 and 1200 px photos, sized to avoid layout shift, lazily", async () => {
    installFetch(() => page([eventJson(1, "Deep Cove Coastal Hike")]))
    renderSection()
    const image = (await screen.findByRole("img")) as HTMLImageElement

    expect(image).toHaveAttribute("src", "/media/events/deep-cove-600.jpg")
    expect(image).toHaveAttribute(
      "srcset",
      "/media/events/deep-cove-600.jpg 600w, /media/events/deep-cove.jpg 1200w",
    )
    expect(image).toHaveAttribute("width", "600")
    expect(image).toHaveAttribute("height", "400")
    expect(image).toHaveAttribute("loading", "lazy")
    expect(image).toHaveAttribute("decoding", "async")
    expect(image.getAttribute("alt")).toMatch(/inlet/i)
  })

  it("does not invent a location or difficulty for an event it has no entry for", async () => {
    installFetch(() => page([eventJson(1, "Moonlight Paddle")]))
    const { container } = renderSection()
    const link = await screen.findByRole("link", { name: /Moonlight Paddle/ })

    expect(link.textContent).not.toMatch(/BC|Easy|Moderate|Challenging|Hard/)
    expect(within(link).queryByText("Demo event")).not.toBeInTheDocument()
    expect(container.querySelector(".event-card-line svg.lucide-map-pin")).toBeNull()
    // The generic photo is decorative.
    const image = container.querySelector("img") as HTMLImageElement
    expect(image).toHaveAttribute("src", "/media/events/outdoor-fallback-600.jpg")
    expect(image).toHaveAttribute("alt", "")
    expect(within(link).getByText("3 of 8 registered")).toBeInTheDocument()
  })

  it("falls back to the generic photo when the event's own fails, and never needs an external request", async () => {
    installFetch(() => page([eventJson(1, "Buntzen Lake Adventure")]))
    const { container } = renderSection()
    await screen.findByText("Buntzen Lake Adventure")

    const own = container.querySelector("img") as HTMLImageElement
    expect(own.getAttribute("src")).toBe("/media/events/buntzen-lake-600.jpg")
    fireEvent.error(own)

    await waitFor(() => {
      const next = container.querySelector("img") as HTMLImageElement
      expect(next.getAttribute("src")).toBe("/media/events/outdoor-fallback-600.jpg")
      expect(next.getAttribute("alt")).toBe("")
    })

    // Even the generic one failing leaves a calm frame, not a broken glyph.
    fireEvent.error(container.querySelector("img") as HTMLImageElement)
    await waitFor(() => expect(container.querySelector("img")).toBeNull())

    for (const element of container.querySelectorAll("img, source")) {
      const source = element.getAttribute("src") ?? ""
      expect(source.startsWith("/")).toBe(true)
    }
  })

  it("says Registration full only when the persisted count reached capacity", async () => {
    installFetch(() =>
      page([eventJson(1, "Deep Cove Coastal Hike", { capacity: 8, registeredCount: 8 })]),
    )
    renderSection()
    const link = await screen.findByRole("link", { name: /Deep Cove Coastal Hike/ })
    expect(within(link).getByText("Registration full")).toBeInTheDocument()
    expect(within(link).getByText("8 of 8 registered")).toBeInTheDocument()
  })
})
