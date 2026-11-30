import { render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { PublicHeader } from "./PublicHeader"

vi.mock("@/features/auth/authBoundary", () => ({
  requestAuthentication: vi.fn(),
  useAuthControlStates: () => ({
    navigation: "default",
    "gate-sign-in": "default",
    "gate-create-account": "default",
  }),
}))

function renderHeader(eventsCurrent?: boolean) {
  render(
    <MemoryRouter>
      <PublicHeader
        discoverHref="#discover"
        onBrand={() => undefined}
        onDiscover={() => undefined}
        eventsCurrent={eventsCurrent}
      />
    </MemoryRouter>,
  )
  return screen.getByRole("banner")
}

describe("the public header", () => {
  it("offers Events to anonymous visitors, after Discover, and nothing personal", () => {
    const header = renderHeader()
    const links = within(header).getAllByRole("link")
    expect(links.map((link) => link.textContent)).toEqual([
      "Outdoor Trip Companion",
      "Discover",
      "Events",
    ])
    expect(within(header).getByRole("link", { name: "Events" })).toHaveAttribute("href", "/events")
    expect(within(header).getByRole("button", { name: "Sign in" })).toBeInTheDocument()
    for (const personal of ["Plans", "Gear", "Memories", "My events"]) {
      expect(within(header).queryByRole("link", { name: personal })).not.toBeInTheDocument()
    }
  })

  it("marks Events as the current page only when asked", () => {
    expect(
      within(renderHeader()).getByRole("link", { name: "Events" }),
    ).not.toHaveAttribute("aria-current")
  })

  it("marks Events as the current page on the event list", () => {
    expect(
      within(renderHeader(true)).getByRole("link", { name: "Events" }),
    ).toHaveAttribute("aria-current", "page")
  })
})
