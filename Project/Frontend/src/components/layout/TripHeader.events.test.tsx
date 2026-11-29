import { render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import { HomeHeader } from "@/features/home/HomeHeader"
import { TripHeader } from "./TripHeader"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

function linkNames(banner: HTMLElement) {
  return within(banner)
    .getAllByRole("link")
    .map((link) => link.textContent)
}

describe("the Events link (FEATURE-015 AC-1)", () => {
  it("sits after Plans and before Gear in the trip header", () => {
    render(
      <MemoryRouter initialEntries={["/plans"]}>
        <TripHeader surface="base" />
      </MemoryRouter>,
    )
    expect(linkNames(screen.getByRole("banner"))).toEqual([
      "Outdoor Trip Companion",
      "Plans",
      "Events",
      "Gear",
      "Memories",
    ])
  })

  it.each([
    ["/events", true],
    ["/events/mine", false],
    ["/events/aaaaaaaa-1111-4111-8111-111111111111", false],
    ["/plans", false],
  ])("marks itself as the current page on %s: %s", (path, current) => {
    render(
      <MemoryRouter initialEntries={[path]}>
        <TripHeader surface="base" />
      </MemoryRouter>,
    )
    const link = screen.getByRole("link", { name: "Events" })
    if (current) {
      expect(link).toHaveAttribute("aria-current", "page")
    } else {
      expect(link).not.toHaveAttribute("aria-current")
    }
  })

  it("is in the home header after Plans too", () => {
    render(
      <MemoryRouter initialEntries={["/home"]}>
        <HomeHeader />
      </MemoryRouter>,
    )
    const names = linkNames(screen.getByRole("banner"))
    expect(names.indexOf("Events")).toBe(names.indexOf("Plans") + 1)
    expect(names.indexOf("Gear")).toBe(names.indexOf("Events") + 1)
    expect(screen.getByRole("link", { name: "Events" })).toHaveAttribute("href", "/events")
  })
})
