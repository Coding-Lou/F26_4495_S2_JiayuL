import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { takeReturnDestination } from "@/features/auth/returnDestination"
import { authControl, authModule } from "@/test/authMock"
import { installFetch, jsonResponse, type Call } from "@/test/http"
import { endRegistrationSessions } from "../state/registrationStore"

/*
 * The public Group Events routes, driven through the application's real
 * route table. Only the network (`fetch`), the identity module's token
 * provider, and the browser's redirect (`beginAuthentication`) are replaced;
 * the guard, the gate, the frames, the request layers, the hooks, and the
 * screens are the real ones. Mocked-network tests do not prove the behavior
 * of the real backend.
 */

vi.mock("@/features/auth", async (importActual) => {
  const actual = await importActual<typeof import("@/features/auth")>()
  const { authModule: mock } = await import("@/test/authMock")
  return { ...actual, ...mock }
})

vi.mock("@/features/auth/useAuth", async () => {
  const { authControl: control } = await import("@/test/authMock")
  return { useAuth: () => ({ status: control.status, displayName: null }) }
})

vi.mock("@/features/auth/authSession", async (importActual) => {
  const actual = await importActual<typeof import("@/features/auth/authSession")>()
  return { ...actual, beginAuthentication: vi.fn(async () => undefined) }
})

vi.mock("@/pages/GearStudioRoute", () => ({ GearStudioRoute: () => <p>studio</p> }))

vi.mock("@/pages/LazyRoutes", async () => {
  const { EventsListScreen } = await import("@/features/events/components/EventsListScreen")
  const { EventDetailScreen } = await import("@/features/events/components/EventDetailScreen")
  const { MyEventsScreen } = await import("@/features/events/components/MyEventsScreen")
  const stub = (name: string) => () => <p>{name}</p>
  return {
    EventsRoute: EventsListScreen,
    EventDetailRoute: EventDetailScreen,
    MyEventsRoute: MyEventsScreen,
    DiscoverRoute: stub("discover page"),
    HomeRoute: stub("home page"),
    TrailDetailRoute: stub("trail detail"),
    TripPreparationRoute: stub("trip preparation"),
    GearRoute: stub("gear"),
    PlansRoute: stub("plans"),
    MemoriesRoute: stub("memories"),
    MemoryDetailRoute: stub("memory"),
    MemoryCreateRoute: stub("new memory"),
    MemoryEditRoute: stub("edit memory"),
  }
})

const { beginAuthentication } = await import("@/features/auth/authSession")
const { appRoutes } = await import("@/app/router/routes")

const ID = "aaaaaaaa-1111-4111-8111-111111111111"
const TRAIL = "bbbbbbbb-2222-4222-8222-222222222222"

function eventJson(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    trailId: TRAIL,
    title: "Moonlight Paddle",
    description: "Bring a headlamp.",
    capacity: 20,
    registeredCount: 4,
    startsAt: "2030-03-02T17:00:00Z",
    endsAt: "2030-03-02T20:00:00Z",
    registrationOpensAt: "2020-01-01T00:00:00Z",
    registrationClosesAt: "2031-03-01T00:00:00Z",
    status: "OPEN",
    createdAt: "2029-12-01T00:00:00Z",
    ...overrides,
  }
}

const trailJson = {
  id: TRAIL,
  name: "Quarry Rock",
  description: "x",
  difficulty: "EASY",
  distanceKm: 3.8,
  elevationGainM: 100,
  estimatedDurationMin: 90,
  latitude: 49.3,
  longitude: -122.9,
  source: "DEMO_SEED",
  scenery: [],
  coverImageUrl: null,
  baselineGearRequirements: [],
  route: null,
}

type Script = {
  list?: unknown[]
  detail?: Record<string, unknown>
  status?: Record<string, unknown>
}

function backend(script: Script = {}) {
  return installFetch((call: Call) => {
    if (/^\/api\/group-events\?/.test(call.url)) {
      const items = script.list ?? [eventJson()]
      return jsonResponse(200, {
        items,
        page: 0,
        size: 20,
        totalItems: items.length,
        totalPages: 1,
      })
    }
    const statusMatch = /^\/api\/group-events\/([^/]+)\/registrations\/me$/.exec(call.url)
    if (statusMatch !== null) {
      return jsonResponse(200, script.status ?? { status: "NOT_REGISTERED", registration: null })
    }
    if (/^\/api\/group-events\/[^/?]+$/.test(call.url)) {
      return jsonResponse(200, script.detail ?? eventJson())
    }
    if (/^\/api\/trails\//.test(call.url)) {
      return jsonResponse(200, trailJson)
    }
    return new Response(null, { status: 404 })
  })
}

function renderApp(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  })
  const router = createMemoryRouter(appRoutes, { initialEntries: [path] })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

const eventCalls = (calls: readonly Call[]) =>
  calls.filter((call) => call.url.startsWith("/api/group-events"))

function signedOut() {
  authControl.subject = null
  authControl.status = "unauthenticated"
}

function signedIn() {
  authControl.subject = "subject-1"
  authControl.status = "authenticated"
}

beforeEach(() => {
  signedOut()
  vi.clearAllMocks()
})

afterEach(() => {
  endRegistrationSessions()
  signedIn()
})

describe("/events for a visitor without a session", () => {
  it("lists events from the public read: no token, no redirect, no personal links", async () => {
    const { calls } = backend()
    const router = renderApp("/events")

    expect(await screen.findByText("Moonlight Paddle")).toBeInTheDocument()
    expect(router.state.location.pathname).toBe("/events")
    expect(beginAuthentication).not.toHaveBeenCalled()
    expect(authModule.getAccessToken).not.toHaveBeenCalled()

    expect(eventCalls(calls)).toHaveLength(1)
    expect(calls.every((call) => !call.headers.has("Authorization"))).toBe(true)

    // The public header: brand, Discover, Events (current), Sign in.
    const header = screen.getByRole("banner")
    const names = within(header).getAllByRole("link").map((link) => link.textContent)
    expect(names).toEqual(["Outdoor Trip Companion", "Discover", "Events"])
    expect(within(header).getByRole("link", { name: "Events" })).toHaveAttribute("aria-current", "page")
    expect(within(header).getByRole("button", { name: "Sign in" })).toBeInTheDocument()
    for (const personal of ["Plans", "Gear", "Memories", "My events"]) {
      expect(screen.queryByRole("link", { name: personal })).not.toBeInTheDocument()
    }
    // No status read for any row.
    expect(calls.some((call) => call.url.includes("/registrations"))).toBe(false)
  })

  it("Discover in the header goes back to the homepage's Discover", async () => {
    backend()
    const router = renderApp("/events")
    await screen.findByText("Moonlight Paddle")
    await userEvent.click(screen.getByRole("link", { name: "Discover" }))
    await waitFor(() => expect(router.state.location.pathname).toBe("/"))
    expect(router.state.location.hash).toBe("#discover")
  })

  it("hides the sibling My events link, and still offers its filters", async () => {
    backend()
    renderApp("/events")
    await screen.findByText("Moonlight Paddle")
    expect(screen.queryByRole("navigation", { name: "Events" })).not.toBeInTheDocument()
    expect(screen.getByRole("searchbox", { name: "Search events" })).toBeInTheDocument()
  })

  it("does not request the trail of an event whose trail is a stand-in, and shows its place instead", async () => {
    const { calls } = backend({
      list: [
        eventJson({ title: "Buntzen Lake Adventure" }),
        eventJson({ id: "cccccccc-1111-4111-8111-111111111111", title: "Deep Cove Coastal Hike" }),
      ],
    })
    renderApp("/events")
    await screen.findByText("Buntzen Lake Adventure")

    expect(screen.getByText("Anmore, BC · Moderate")).toBeInTheDocument()
    // Deep Cove's trail is a real match: its trail is shown.
    expect(await screen.findByText(/Quarry Rock/)).toBeInTheDocument()
    const trailReads = calls.filter((call) => call.url.startsWith("/api/trails/"))
    // One trail request, for Deep Cove only; the stand-in sends none.
    expect(trailReads).toHaveLength(1)
    expect(screen.queryByText(/Buntzen Lake Adventure.*Quarry Rock/)).not.toBeInTheDocument()
  })
})

describe("/events/:id for a visitor without a session", () => {
  it("renders the event without a token, a status read, or polling", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const { calls } = backend()
      renderApp(`/events/${ID}`)

      expect(await screen.findByRole("heading", { level: 1, name: "Moonlight Paddle" })).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Join event" })).toBeInTheDocument()
      expect(screen.getByText("Sign in to join this adventure.")).toBeInTheDocument()
      expect(screen.getByText("4 of 20 registered")).toBeInTheDocument()

      await vi.advanceTimersByTimeAsync(20_000)
      expect(authModule.getAccessToken).not.toHaveBeenCalled()
      expect(calls.some((call) => call.url.includes("/registrations"))).toBe(false)
      expect(calls.every((call) => !call.headers.has("Authorization"))).toBe(true)
      expect(eventCalls(calls).map((call) => call.method)).toEqual(["GET"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("Join event starts sign-in with this event as the return destination, and joins nothing", async () => {
    const { calls } = backend()
    renderApp(`/events/${ID}`)
    await userEvent.click(await screen.findByRole("button", { name: "Join event" }))

    expect(beginAuthentication).toHaveBeenCalledTimes(1)
    expect(beginAuthentication).toHaveBeenCalledWith("gate-sign-in")
    expect(takeReturnDestination()).toBe(`/events/${ID}`)
    // No join, no status read, no request carrying a token.
    expect(calls.filter((call) => call.method !== "GET")).toHaveLength(0)
    expect(calls.some((call) => call.url.includes("/registrations"))).toBe(false)
    expect(authModule.getAccessToken).not.toHaveBeenCalled()
  })

  it("after sign-in the same page is the normal signed-in state and nothing is submitted by itself", async () => {
    signedIn()
    const { calls } = backend()
    renderApp(`/events/${ID}`)

    // The status read happens, then Register is offered: the user presses it.
    const register = await screen.findByRole("button", { name: "Register for this event" })
    expect(screen.queryByRole("button", { name: "Join event" })).not.toBeInTheDocument()
    const reads = calls.filter((call) => call.url.endsWith("/registrations/me"))
    expect(reads).toHaveLength(1)
    expect(reads[0].headers.get("Authorization")).toBe("Bearer test-token")
    // The event itself is still read without a token.
    expect(
      calls.find((call) => call.url === `/api/group-events/${ID}`)?.headers.has("Authorization"),
    ).toBe(false)

    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(0)
    expect(register).toBeInTheDocument()
  })

  it("waits while the session is being restored: no Join, no status read", async () => {
    authControl.status = "initializing"
    authControl.subject = null
    const { calls } = backend()
    renderApp(`/events/${ID}`)
    await screen.findByRole("heading", { level: 1, name: "Moonlight Paddle" })
    expect(screen.queryByRole("button", { name: "Join event" })).not.toBeInTheDocument()
    expect(calls.some((call) => call.url.includes("/registrations"))).toBe(false)
  })

  it("a full event shows its state and no Join prompt", async () => {
    backend({ detail: eventJson({ capacity: 8, registeredCount: 8 }) })
    renderApp(`/events/${ID}`)
    expect(await screen.findByText("This event may be full.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Join event" })).not.toBeInTheDocument()
    expect(screen.queryByText("Sign in to join this adventure.")).not.toBeInTheDocument()
  })

  it.each([
    ["CANCELLED", "This event was cancelled."],
    ["COMPLETED", "This event has ended."],
  ])("a %s event is viewable and says so", async (status, line) => {
    backend({ detail: eventJson({ status }) })
    renderApp(`/events/${ID}`)
    expect((await screen.findAllByText(line)).length).toBeGreaterThan(0)
    expect(screen.queryByRole("button", { name: "Join event" })).not.toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find other events" })).toBeInTheDocument()
  })

  it("a stand-in trail is not shown; the presentation's place is", async () => {
    const { calls } = backend({ detail: eventJson({ title: "Lynn Canyon Forest Escape" }) })
    renderApp(`/events/${ID}`)
    await screen.findByRole("heading", { level: 1, name: "Lynn Canyon Forest Escape" })
    expect(screen.getByText("North Vancouver, BC")).toBeInTheDocument()
    expect(screen.getByText("Demo event")).toBeInTheDocument()
    expect(screen.queryByRole("link", { name: /View trail/ })).not.toBeInTheDocument()
    expect(calls.some((call) => call.url.startsWith("/api/trails/"))).toBe(false)
  })

  it("an event with no presentation entry shows its trail as before", async () => {
    backend()
    renderApp(`/events/${ID}`)
    expect(await screen.findByText("Quarry Rock")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /View trail/ })).toBeInTheDocument()
  })
})

describe("/events/mine", () => {
  it("stays protected: a visitor without a session is sent to the gate and nothing is read", async () => {
    const { calls } = backend()
    const router = renderApp("/events/mine")

    await waitFor(() => expect(router.state.location.pathname).toBe("/"))
    expect(await screen.findByText("discover page")).toBeInTheDocument()
    expect(screen.queryByRole("heading", { name: "My events" })).not.toBeInTheDocument()
    expect(calls).toHaveLength(0)
    expect(beginAuthentication).not.toHaveBeenCalled()
  })

  it("is still the signed-in user's page", async () => {
    signedIn()
    backend()
    renderApp("/events/mine")
    expect(await screen.findByRole("heading", { level: 1, name: "My events" })).toBeInTheDocument()
  })
})

describe("the signed-in frame is unchanged", () => {
  it("shows the trip header, with Events after Plans", async () => {
    signedIn()
    backend()
    renderApp("/events")
    await screen.findByText("Moonlight Paddle")
    expect(screen.getByRole("link", { name: "My events" })).toBeInTheDocument()
    const names = within(screen.getByRole("banner")).getAllByRole("link").map((l) => l.textContent)
    expect(names.slice(0, 3)).toEqual(["Outdoor Trip Companion", "Plans", "Events"])
  })
})
