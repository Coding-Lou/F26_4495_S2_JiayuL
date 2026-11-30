import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { authControl } from "@/test/authMock"
import { installFetch, jsonResponse } from "@/test/http"
import { PublicHomeScreen } from "./PublicHomeScreen"

// Mocked network. The identity module is replaced only where the events code
// reads it; the homepage's own boundary (`authBoundary`) is the real one.
vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)
vi.mock("@/features/auth/authBoundary", () => ({
  requestAuthentication: vi.fn(),
  useAuthControlStates: () => ({
    navigation: "default",
    "gate-sign-in": "default",
    "gate-create-account": "default",
  }),
  chooseGateAction: vi.fn(),
  startTrailPlanning: vi.fn(),
  takeAuthBoundaryArrivalFocus: () => false,
  presentAuthBoundaryArrival: () => () => undefined,
  useAuthBoundaryNotice: () => null,
  authBoundaryNoticeSurface: () => "page",
  authBoundaryNoticeText: () => "",
  authBoundaryNoticeTone: () => "info",
  dismissAuthBoundaryNotice: () => undefined,
  authBoundaryLabels: { signIn: "Sign in", createAccount: "Create account", group: "Account" },
}))

class QuietObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return []
  }
}

beforeEach(() => {
  authControl.subject = null
  vi.stubGlobal("IntersectionObserver", QuietObserver)
  vi.stubGlobal("ResizeObserver", QuietObserver)
  Object.defineProperty(window, "scrollTo", { value: () => undefined, writable: true })
  Object.defineProperty(HTMLMediaElement.prototype, "play", {
    value: () => Promise.resolve(),
    configurable: true,
  })
  Object.defineProperty(HTMLMediaElement.prototype, "pause", {
    value: () => undefined,
    configurable: true,
  })
})

describe("the public homepage", () => {
  it("puts Upcoming adventures between the Hero and Discover, and the document still ends at Discover", async () => {
    installFetch((call) =>
      call.url.startsWith("/api/group-events?")
        ? jsonResponse(200, { items: [], page: 0, size: 24, totalItems: 0, totalPages: 1 })
        : new Response(null, { status: 500 }),
    )
    const { container } = render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <PublicHomeScreen />
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const main = container.querySelector("main.public-home-main") as HTMLElement
    const sections = Array.from(main.children).map((child) => child.className)
    expect(sections).toHaveLength(3)

    const upcoming = main.querySelector("section.upcoming") as HTMLElement
    const discover = main.querySelector("section.discover") as HTMLElement
    expect(upcoming).not.toBeNull()
    expect(discover).not.toBeNull()
    expect(main.lastElementChild).toBe(discover)
    expect(upcoming.nextElementSibling).toBe(discover)
    // After the Hero (the first child), before Discover.
    expect(main.children[1]).toBe(upcoming)
    expect(screen.getByRole("heading", { level: 2, name: "Upcoming adventures" })).toBeInTheDocument()
    // The header carries Events for visitors.
    expect(screen.getByRole("link", { name: "Events" })).toHaveAttribute("href", "/events")
  })
})
