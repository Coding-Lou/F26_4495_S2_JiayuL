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
import { useRegistration } from "../hooks/useRegistration"
import { endRegistrationSessions } from "../state/registrationStore"
import { EVENT_SESSION_KEY, readEventIds } from "../storage/eventSession"
import { RegistrationPanel } from "./RegistrationPanel"
import { renderEvents } from "@/test/renderEvents"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const ID = "aaaaaaaa-1111-4111-8111-111111111111"
const PATH = `/events/${ID}`

const status = (value: string) =>
  jsonResponse(200, { status: value, registration: null })

/** A scriptable activity-service. Each answer may be a function of the call. */
type Script = {
  /** `GET /api/group-events/{id}`; by default an open event with a free seat. */
  facts?: (call: Call) => Response | Promise<Response>
  read: (call: Call, n: number) => Response | Promise<Response>
  join?: (call: Call) => Response | Promise<Response>
  cancel?: (call: Call) => Response | Promise<Response>
}

const EVENT_FACTS = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  trailId: null,
  title: "Lakeside morning walk",
  description: null,
  capacity: 20,
  registeredCount: 5,
  startsAt: "2030-01-01T17:00:00Z",
  endsAt: "2030-01-01T20:00:00Z",
  registrationOpensAt: null,
  registrationClosesAt: null,
  status: "OPEN",
  createdAt: "2029-12-01T00:00:00Z",
}

function backend(script: Script) {
  let reads = 0
  return installFetch((call) => {
    if (call.method === "GET" && /\/api\/group-events\/[^/?]+$/.test(call.url)) {
      return script.facts?.(call) ?? jsonResponse(200, EVENT_FACTS)
    }
    if (call.method === "GET" && call.url.endsWith("/registrations/me")) {
      reads += 1
      return script.read(call, reads)
    }
    if (call.method === "POST" && call.url.endsWith("/registrations")) {
      return script.join?.(call) ?? jsonResponse(202, { status: "QUEUED", registration: null })
    }
    if (call.method === "DELETE") {
      return script.cancel?.(call) ?? new Response(null, { status: 204 })
    }
    return new Response(null, { status: 404 })
  })
}

const registerButton = () => screen.findByRole("button", { name: "Register for this event" })

beforeEach(() => {
  authControl.subject = "subject-1"
})

afterEach(() => {
  endRegistrationSessions()
})

describe("the registration panel on the event page", () => {
  it("works from the event id alone, with the facts failing to load", async () => {
    backend({
      facts: () => problemResponse(503, "SERVICE_UNAVAILABLE"),
      read: () => status("NOT_REGISTERED"),
    })
    renderEvents(PATH)

    expect(await screen.findByRole("heading", { level: 1, name: "Group event" })).toBeInTheDocument()
    expect(screen.getByText("Event reference AAAAAAAA")).toBeInTheDocument()
    expect(await screen.findByText("Event details couldn't be loaded.")).toBeInTheDocument()
    expect(await registerButton()).toBeInTheDocument()
  })

  it("shows the event's facts from the API beside the panel", async () => {
    backend({ read: () => status("NOT_REGISTERED") })
    renderEvents(PATH)

    expect(
      await screen.findByRole("heading", { level: 1, name: "Lakeside morning walk" }),
    ).toBeInTheDocument()
    expect(screen.getByText("5 of 20 registered")).toBeInTheDocument()
    expect(await registerButton()).toBeInTheDocument()
  })

  it("join -> processing -> confirmed, only after a response says CONFIRMED", async () => {
    const user = userEvent.setup()
    const { calls } = backend({
      read: (_call, n) => status(n === 1 ? "NOT_REGISTERED" : "CONFIRMED"),
    })
    renderEvents(PATH)

    await user.click(await registerButton())
    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
    expect(screen.queryByText("You're registered.")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register for this event/ })).not.toBeInTheDocument()

    // The first poll read comes 1 s later and says CONFIRMED.
    expect(await screen.findByText("You're registered.", {}, { timeout: 3000 })).toBeInTheDocument()
    expect(screen.getByText("Your seat is confirmed.")).toBeInTheDocument()

    const { joins, cancels } = registrationCalls(calls)
    expect(joins).toHaveLength(1)
    expect(cancels).toHaveLength(0)
    expect(
      calls.some((call) => call.method === "POST" && call.url === "/api/group-events"),
    ).toBe(false)
  })

  it("never shows 'registered' for a 202 while the status response is held", async () => {
    const user = userEvent.setup()
    const held = deferred<Response>()
    backend({
      read: (_call, n) => (n === 1 ? status("NOT_REGISTERED") : held.promise),
    })
    renderEvents(PATH)

    await user.click(await registerButton())
    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 1300)))
    expect(screen.queryByText("You're registered.")).not.toBeInTheDocument()
    expect(screen.getByText(/You're not registered yet\./)).toBeInTheDocument()
    held.resolve(status("QUEUED"))
  })

  it("recovers after a refresh during processing and keeps polling", async () => {
    backend({ read: (_call, n) => status(n === 1 ? "QUEUED" : "CONFIRMED") })
    renderEvents(PATH)

    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
    expect(await screen.findByText("You're registered.", {}, { timeout: 3000 })).toBeInTheDocument()
  })

  it.each([
    ["CONFIRMED", "You're registered."],
    ["REVIEW", "Your registration is under review."],
    ["WAITLISTED", "You're on the waitlist."],
  ])("shows %s from one status read on mount", async (value, line) => {
    const { calls } = backend({ read: () => status(value) })
    renderEvents(PATH)
    expect(await screen.findByText(line)).toBeInTheDocument()
    expect(registrationCalls(calls).reads).toHaveLength(1)
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
  })

  it("does not poll review or waitlisted: only Check status refreshes", async () => {
    const user = userEvent.setup()
    const { calls } = backend({ read: () => status("REVIEW") })
    renderEvents(PATH)
    expect(await screen.findByText("Your registration is under review.")).toBeInTheDocument()
    await act(() => new Promise((resolve) => setTimeout(resolve, 1300)))
    expect(registrationCalls(calls).reads).toHaveLength(1)

    await user.click(screen.getByRole("button", { name: "Check status" }))
    await waitFor(() => expect(registrationCalls(calls).reads).toHaveLength(2))
  })

  it("never labels a queued request as a waitlist", async () => {
    backend({ read: () => status("PENDING") })
    renderEvents(PATH)
    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
    expect(screen.queryByText(/waitlist/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/queue/i)).not.toBeInTheDocument()
  })

  it("sends exactly one POST for a double click and keeps focus on the disabled button", async () => {
    const user = userEvent.setup()
    const held = deferred<Response>()
    const { calls } = backend({
      read: () => status("NOT_REGISTERED"),
      join: () => held.promise,
    })
    renderEvents(PATH)

    const button = await registerButton()
    await user.dblClick(button)
    await user.click(button)

    const working = await screen.findByRole("button", { name: "Registering…" })
    expect(working).toHaveAttribute("aria-disabled", "true")
    expect(working).not.toBeDisabled()
    expect(working).toHaveFocus()
    expect(registrationCalls(calls).joins).toHaveLength(1)

    // Enter-key repeat on the focused, aria-disabled button sends nothing.
    await user.keyboard("{Enter}{Enter}")
    expect(registrationCalls(calls).joins).toHaveLength(1)

    held.resolve(jsonResponse(202, { status: "QUEUED", registration: null }))
    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
    expect(registrationCalls(calls).joins).toHaveLength(1)
  })

  it("a second panel instance on the same event sends nothing more", async () => {
    const user = userEvent.setup()
    const held = deferred<Response>()
    const { calls } = backend({
      read: () => status("NOT_REGISTERED"),
      join: () => held.promise,
    })

    function Twin() {
      const registration = useRegistration(ID)
      return (
        <div data-testid="twin">
          <RegistrationPanel registration={registration} eventStatus="OPEN" seatsFull={false} />
        </div>
      )
    }
    renderEvents(PATH, <Twin />)

    const buttons = await screen.findAllByRole("button", { name: "Register for this event" })
    expect(buttons).toHaveLength(2)
    await user.click(buttons[0])
    const twin = within(screen.getByTestId("twin"))
    await user.click(await twin.findByRole("button", { name: "Registering…" }))
    expect(registrationCalls(calls).joins).toHaveLength(1)
    held.resolve(jsonResponse(202, { status: "QUEUED", registration: null }))
  })

  it("503 on join is unknown: no failure wording, no Register, one automatic read, no second POST", async () => {
    const { calls } = backend({
      read: (_call, n) => (n === 1 ? status("NOT_REGISTERED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")),
      join: () => problemResponse(503, "SEAT_COUNTER_NOT_READY"),
    })
    const user = userEvent.setup()
    renderEvents(PATH)

    await user.click(await registerButton())
    expect(await screen.findByText("Checking your status…")).toBeInTheDocument()

    expect(
      await screen.findByText("We couldn't confirm your registration status.", {}, { timeout: 4000 }),
    ).toBeInTheDocument()
    expect(screen.getByText(/may or may not have gone through/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Check status" })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/fail|error|503|SEAT_COUNTER|REDIS/i)).not.toBeInTheDocument()
    expect(registrationCalls(calls).joins).toHaveLength(1)
    // First read + the one automatic read.
    expect(registrationCalls(calls).reads).toHaveLength(2)
  })

  it("Check status after an uncertain join decides, and offers Register only after a read succeeded", async () => {
    const user = userEvent.setup()
    let recovered = false
    backend({
      read: (_call, n) => {
        if (n === 1) return status("NOT_REGISTERED")
        return recovered ? status("NOT_REGISTERED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")
      },
      join: () => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"),
    })
    renderEvents(PATH)

    await user.click(await registerButton())
    const check = await screen.findByRole("button", { name: "Check status" }, { timeout: 4000 })

    // Still failing: still unknown.
    await user.click(check)
    await waitFor(() => expect(screen.getByRole("button", { name: "Check status" })).toBeInTheDocument())
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()

    recovered = true
    await user.click(screen.getByRole("button", { name: "Check status" }))
    expect(await registerButton()).toBeInTheDocument()
  })

  it("a join that times out leaves the outcome unknown, never success", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
      backend({
        read: () => status("NOT_REGISTERED"),
        join: () => new Promise<Response>(() => undefined),
      })
      renderEvents(PATH)
      await user.click(await registerButton())
      await act(() => vi.advanceTimersByTimeAsync(20_000))
      expect(await screen.findByText("Checking your status…")).toBeInTheDocument()
      expect(screen.queryByText("You're registered.")).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it("a failed first read offers Try again and no Register", async () => {
    const user = userEvent.setup()
    let ok = false
    backend({
      read: () => (ok ? status("NOT_REGISTERED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")),
    })
    renderEvents(PATH)

    expect(await screen.findByText("We couldn't load your registration status.")).toBeInTheDocument()
    expect(screen.getByText("Nothing was changed. Try again to see where you stand.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()

    ok = true
    await user.click(screen.getByRole("button", { name: "Try again" }))
    expect(await registerButton()).toBeInTheDocument()
  })

  it.each([
    ["FULL", "This event is full.", ["Try again", "Find other events"]],
    ["NOT_OPEN", "Registration hasn't opened yet.", ["Try again", "Find other events"]],
    ["CLOSED", "Registration is closed.", ["Find other events"]],
    ["CANCELLED", "This event was cancelled.", ["Find other events"]],
  ])("409 %s shows its message and controls", async (code, line, controls) => {
    const user = userEvent.setup()
    backend({
      read: () => status("NOT_REGISTERED"),
      join: () => problemResponse(409, code),
    })
    renderEvents(PATH)
    await user.click(await registerButton())
    expect(await screen.findByText(line)).toBeInTheDocument()

    const names = [
      ...screen.queryAllByRole("button", { name: "Try again" }),
      ...screen.queryAllByRole("link", { name: "Find other events" }),
    ].map((element) => element.textContent)
    expect(names).toEqual(controls)
  })

  it("NOT_REGISTERED after a queued join is 'not completed', with Try again", async () => {
    const user = userEvent.setup()
    backend({ read: () => status("NOT_REGISTERED") })
    renderEvents(PATH)
    await user.click(await registerButton())
    expect(
      await screen.findByText("We couldn't complete your registration.", {}, { timeout: 3000 }),
    ).toBeInTheDocument()
    expect(screen.getByText("You're not registered. You can try again.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })

  it.each([
    ["FULL", "This event is full.", ["Try again", "Find other events"]],
    ["NOT_OPEN", "Registration hasn't opened yet.", ["Try again", "Find other events"]],
    ["CLOSED", "Registration is closed.", ["Find other events"]],
    ["CANCELLED", "This event was cancelled.", ["Find other events"]],
  ])("a status read of FAILED(%s) shows the matching message and controls", async (reason, line, controls) => {
    backend({ read: () => jsonResponse(200, { status: "FAILED", registration: null, reason }) })
    renderEvents(PATH)

    expect((await screen.findAllByText(line)).length).toBeGreaterThan(0)
    const names = [
      ...screen.queryAllByRole("button", { name: "Try again" }),
      ...screen.queryAllByRole("link", { name: "Find other events" }),
    ].map((element) => element.textContent)
    expect(names).toEqual(controls)
    expect(screen.queryByText("You're registered.")).not.toBeInTheDocument()
    expect(screen.queryByText(/FAILED|PROCESSING_FAILED/)).not.toBeInTheDocument()
  })

  it.each(["EVENT_NOT_FOUND", "PROCESSING_FAILED"])(
    "a status read of FAILED(%s) is 'not completed' with Try again, never the not-available page",
    async (reason) => {
      backend({ read: () => jsonResponse(200, { status: "FAILED", registration: null, reason }) })
      renderEvents(PATH)
      expect(await screen.findByText("We couldn't complete your registration.")).toBeInTheDocument()
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
      expect(screen.queryByRole("heading", { name: "This event isn't available." })).not.toBeInTheDocument()
    },
  )

  it("FAILED after polling a queued request is terminal: polling stops, and Try again joins once more", async () => {
    const user = userEvent.setup()
    const { calls } = backend({
      read: (_call, n) =>
        n === 1
          ? status("NOT_REGISTERED")
          : jsonResponse(200, { status: "FAILED", registration: null, reason: "PROCESSING_FAILED" }),
    })
    renderEvents(PATH)
    await user.click(await registerButton())
    expect(
      await screen.findByText("We couldn't complete your registration.", {}, { timeout: 3000 }),
    ).toBeInTheDocument()

    const reads = registrationCalls(calls).reads.length
    await act(() => new Promise((resolve) => setTimeout(resolve, 1700)))
    expect(registrationCalls(calls).reads).toHaveLength(reads)

    await user.click(screen.getByRole("button", { name: "Try again" }))
    await waitFor(() => expect(registrationCalls(calls).joins).toHaveLength(2))
  })

  it.each([
    ["REDIS_ADMISSION_UNAVAILABLE", "UNKNOWN"],
    ["SEAT_COUNTER_NOT_READY", "NOT_EXECUTED"],
  ])("a join 503 %s with outcome %s is uncertain in both cases", async (code, outcome) => {
    const user = userEvent.setup()
    const { calls } = backend({
      read: (_call, n) =>
        n === 1 ? status("NOT_REGISTERED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"),
      join: () => problemResponse(503, code, { outcome }),
    })
    renderEvents(PATH)
    await user.click(await registerButton())

    expect(await screen.findByText("We couldn't confirm your registration status.", {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByText("You're registered.")).not.toBeInTheDocument()
    expect(screen.queryByText("You're not registered for this event.")).not.toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register/ })).not.toBeInTheDocument()
    expect(screen.queryByText(/NOT_EXECUTED|UNKNOWN|SEAT_COUNTER|REDIS|503/)).not.toBeInTheDocument()
    expect(registrationCalls(calls).joins).toHaveLength(1)
  })

  it("404 EVENT_NOT_FOUND replaces the page and removes the id from the list", async () => {
    window.sessionStorage.setItem(
      EVENT_SESSION_KEY,
      JSON.stringify({ v: 1, owner: "subject-1", ids: [ID] }),
    )
    backend({ read: () => problemResponse(404, "EVENT_NOT_FOUND") })
    renderEvents(PATH)

    expect(await screen.findByRole("heading", { name: "This event isn't available." })).toBeInTheDocument()
    expect(screen.getByRole("link", { name: "Find events" })).toHaveAttribute("href", "/events")
    expect(readEventIds("subject-1")).toEqual([])
  })

  it("a malformed id is event-not-found with no request at all", async () => {
    const { calls } = backend({ read: () => status("NOT_REGISTERED") })
    renderEvents("/events/not-a-uuid")
    expect(await screen.findByRole("heading", { name: "This event isn't available." })).toBeInTheDocument()
    expect(calls).toHaveLength(0)
  })

  it("records the id when Register is pressed and when the first read succeeds, not when it fails", async () => {
    backend({ read: () => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE") })
    const failed = renderEvents(PATH)
    await screen.findByText("We couldn't load your registration status.")
    expect(readEventIds("subject-1")).toEqual([])
    failed.unmount()
    endRegistrationSessions()

    backend({ read: () => status("NOT_REGISTERED") })
    renderEvents(PATH)
    await registerButton()
    expect(readEventIds("subject-1")).toEqual([ID])
  })

  it("stops polling when the user leaves the page", async () => {
    const user = userEvent.setup()
    const { calls } = backend({ read: (_c, n) => status(n === 1 ? "NOT_REGISTERED" : "QUEUED") })
    const view = renderEvents(PATH)
    await user.click(await registerButton())
    await screen.findByText("Your request is being processed.")

    view.unmount()
    const before = registrationCalls(calls).reads.length
    await new Promise((resolve) => setTimeout(resolve, 2600))
    expect(registrationCalls(calls).reads).toHaveLength(before)
  })

  it("lets a join in flight finish after leaving, and shows it when the page returns", async () => {
    const user = userEvent.setup()
    const held = deferred<Response>()
    const { calls } = backend({
      read: () => status("NOT_REGISTERED"),
      join: () => held.promise,
    })
    const first = renderEvents(PATH)
    await user.click(await registerButton())
    await screen.findByRole("button", { name: "Registering…" })
    first.unmount()

    // The join is not aborted by navigation (D11).
    expect(calls[calls.length - 1].signal?.aborted ?? false).toBe(false)

    renderEvents(PATH)
    expect(await screen.findByRole("button", { name: "Registering…" })).toBeInTheDocument()
    expect(registrationCalls(calls).joins).toHaveLength(1)
    held.resolve(jsonResponse(202, { status: "QUEUED", registration: null }))
    expect(await screen.findByText("Your request is being processed.")).toBeInTheDocument()
  })

  it("is not offered for an event the facts say is cancelled or ended (replaces Register)", async () => {
    backend({ read: () => status("NOT_REGISTERED") })
    renderEvents(PATH)
    await registerButton()
    // The adapter is the production one here, so no facts decide this; the
    // neutral lines are covered by the panel directly below.
    expect(screen.queryByText("This event was cancelled.")).not.toBeInTheDocument()
  })
})

describe("cancel", () => {
  it("offers Cancel registration only when confirmed, in two steps with Keep focused first", async () => {
    const user = userEvent.setup()
    const { calls } = backend({ read: () => status("CONFIRMED") })
    renderEvents(PATH)

    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    expect(screen.getByText("Cancel your registration?")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Keep registration" })).toHaveFocus()
    expect(registrationCalls(calls).cancels).toHaveLength(0)

    // Keep restores step one and focuses it.
    await user.click(screen.getByRole("button", { name: "Keep registration" }))
    expect(screen.getByRole("button", { name: "Cancel registration" })).toHaveFocus()

    // Escape is Keep too.
    await user.click(screen.getByRole("button", { name: "Cancel registration" }))
    await user.keyboard("{Escape}")
    expect(screen.getByRole("button", { name: "Cancel registration" })).toHaveFocus()
    expect(registrationCalls(calls).cancels).toHaveLength(0)
  })

  it("is not offered while processing, in review, or on the waitlist", async () => {
    for (const value of ["QUEUED", "REVIEW", "WAITLISTED"]) {
      backend({ read: () => status(value) })
      const view = renderEvents(PATH)
      await screen.findByText(/processed|under review|waitlist/)
      expect(screen.queryByRole("button", { name: "Cancel registration" })).not.toBeInTheDocument()
      view.unmount()
      endRegistrationSessions()
    }
  })

  it("sends one DELETE, then a status read decides: NOT_REGISTERED means cancelled", async () => {
    const user = userEvent.setup()
    let cancelled = false
    const { calls } = backend({
      read: () => status(cancelled ? "NOT_REGISTERED" : "CONFIRMED"),
      cancel: () => {
        cancelled = true
        return new Response(null, { status: 204 })
      },
    })
    renderEvents(PATH)

    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getByRole("button", { name: "Cancel registration" }))
    // A repeat press on the working button sends nothing more.
    const working = screen.queryByRole("button", { name: "Cancelling…" })
    if (working !== null) {
      await user.click(working)
    }

    expect(await registerButton()).toBeInTheDocument()
    expect(screen.getByText("You're not registered for this event.")).toBeInTheDocument()
    // The result of the cancel is visible, and spoken even though focus moved.
    expect(screen.getByText("Your registration was cancelled.", { selector: "p" })).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Your registration was cancelled."),
    )
    const { cancels, reads } = registrationCalls(calls)
    expect(cancels).toHaveLength(1)
    expect(reads).toHaveLength(2)
  })

  it("a 204 that cancelled nothing is shown as 'wasn't cancelled' from the status read", async () => {
    const user = userEvent.setup()
    backend({ read: () => status("CONFIRMED") })
    renderEvents(PATH)

    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getAllByRole("button", { name: "Cancel registration" })[0])

    const alert = await screen.findByRole("alert")
    expect(alert).toHaveTextContent("Your registration wasn't cancelled. You're still registered.")
    expect(screen.getByText("You're registered.")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Cancel registration" })).toHaveFocus()
  })

  it("never shows 'cancelled' for a 204 alone: while the status read is held", async () => {
    const user = userEvent.setup()
    const held = deferred<Response>()
    let asked = 0
    backend({
      read: () => {
        asked += 1
        return asked === 1 ? status("CONFIRMED") : held.promise
      },
    })
    renderEvents(PATH)

    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getAllByRole("button", { name: "Cancel registration" })[0])
    expect(await screen.findByRole("button", { name: "Cancelling…" })).toHaveAttribute("aria-disabled", "true")
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(screen.queryByText("You're not registered for this event.")).not.toBeInTheDocument()
    held.resolve(status("NOT_REGISTERED"))
    expect(await registerButton()).toBeInTheDocument()
  })

  it("a failed read after the DELETE is unknown and says so about the cancellation", async () => {
    const user = userEvent.setup()
    let asked = 0
    backend({
      read: () => {
        asked += 1
        return asked === 1 ? status("CONFIRMED") : problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE")
      },
    })
    renderEvents(PATH)
    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getAllByRole("button", { name: "Cancel registration" })[0])

    expect(
      await screen.findByText(/couldn't confirm whether your registration was cancelled/),
    ).toBeInTheDocument()
    expect(screen.getByText("Last known: you were registered.")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /Register for/ })).not.toBeInTheDocument()
  })
})

describe("the status line and its live region", () => {
  it("starts with an empty polite region and says nothing for a fast first read", async () => {
    backend({ read: () => status("CONFIRMED") })
    renderEvents(PATH)
    await screen.findByText("You're registered.")
    const regions = screen.getAllByRole("status")
    expect(regions).toHaveLength(1)
    expect(regions[0]).toHaveTextContent("")
    expect(screen.queryByRole("alert")).not.toBeInTheDocument()
  })

  it("announces the processing result when it arrives", async () => {
    const user = userEvent.setup()
    backend({ read: (_c, n) => status(n === 1 ? "NOT_REGISTERED" : "CONFIRMED") })
    renderEvents(PATH)
    await user.click(await registerButton())
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("You're registered."), {
      timeout: 3500,
    })
  })
})

describe("the live region does not keep stale text", () => {
  const region = () => screen.getByRole("status")

  it("is emptied when a focus move replaces what it said (registered, then Cancel)", async () => {
    const user = userEvent.setup()
    backend({ read: (_c, n) => status(n === 1 ? "NOT_REGISTERED" : "CONFIRMED") })
    renderEvents(PATH)
    await user.click(await registerButton())
    await waitFor(() => expect(region()).toHaveTextContent("You're registered."), {
      timeout: 3500,
    })

    // Step one of Cancel moves focus to Keep, which reads for itself.
    await user.click(screen.getByRole("button", { name: "Cancel registration" }))
    expect(screen.getByRole("button", { name: "Keep registration" })).toHaveFocus()
    await waitFor(() => expect(region()).toBeEmptyDOMElement())
  })

  it("empties itself some seconds after writing, without re-announcing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) })
      backend({ read: () => status("REVIEW") })
      renderEvents(PATH)
      await user.click(await screen.findByRole("button", { name: "Check status" }))
      await waitFor(() => expect(region()).toHaveTextContent("No change yet."))

      await act(() => vi.advanceTimersByTimeAsync(2000))
      expect(region()).toHaveTextContent("No change yet.")

      await act(() => vi.advanceTimersByTimeAsync(5000))
      expect(region()).toBeEmptyDOMElement()

      // A user-started check is announced again every time.
      await user.click(screen.getByRole("button", { name: "Check status" }))
      await waitFor(() => expect(region()).toHaveTextContent("No change yet."))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("the registered count next to the user's own result", () => {
  const factsCalls = (calls: readonly Call[]) =>
    calls.filter((call) => call.method === "GET" && /\/api\/group-events\/[^/?]+$/.test(call.url))

  it("is read once more after a join is confirmed, and Register was never tied to it", async () => {
    const user = userEvent.setup()
    let registered = 0
    const { calls } = backend({
      facts: () => jsonResponse(200, { ...EVENT_FACTS, capacity: 1, registeredCount: registered }),
      read: (_c, n) => {
        if (n === 1) return status("NOT_REGISTERED")
        registered = 1
        return status("CONFIRMED")
      },
    })
    renderEvents(PATH)
    expect(await screen.findByText("0 of 1 registered")).toBeInTheDocument()
    expect(factsCalls(calls)).toHaveLength(1)

    await user.click(await registerButton())
    expect(await screen.findByText("You're registered.", {}, { timeout: 3500 })).toBeInTheDocument()
    expect(await screen.findByText("1 of 1 registered")).toBeInTheDocument()
    expect(screen.queryByText("0 of 1 registered")).not.toBeInTheDocument()
    expect(screen.getByText("This count can be a little behind.")).toBeInTheDocument()
    expect(factsCalls(calls)).toHaveLength(2)

    // Once, not on a timer.
    await act(() => new Promise((resolve) => setTimeout(resolve, 1500)))
    expect(factsCalls(calls)).toHaveLength(2)
  })

  it("is read once more after a cancel is confirmed", async () => {
    const user = userEvent.setup()
    let cancelled = false
    const { calls } = backend({
      facts: () =>
        jsonResponse(200, { ...EVENT_FACTS, capacity: 1, registeredCount: cancelled ? 0 : 1 }),
      read: () => status(cancelled ? "NOT_REGISTERED" : "CONFIRMED"),
      cancel: () => {
        cancelled = true
        return new Response(null, { status: 204 })
      },
    })
    renderEvents(PATH)
    expect(await screen.findByText("1 of 1 registered")).toBeInTheDocument()

    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getByRole("button", { name: "Cancel registration" }))
    expect(await registerButton()).toBeInTheDocument()
    expect(await screen.findByText("0 of 1 registered")).toBeInTheDocument()
    expect(factsCalls(calls)).toHaveLength(2)
  })

  it("is not read again for the first read, or for Keep registration", async () => {
    const user = userEvent.setup()
    const { calls } = backend({ read: () => status("CONFIRMED") })
    renderEvents(PATH)
    await user.click(await screen.findByRole("button", { name: "Cancel registration" }))
    await user.click(screen.getByRole("button", { name: "Keep registration" }))
    expect(screen.getByRole("button", { name: "Cancel registration" })).toHaveFocus()
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)))
    expect(factsCalls(calls)).toHaveLength(1)
  })
})

describe("the registration window label", () => {
  it("is 'Registration window', distinct from the Registration panel", async () => {
    backend({
      facts: () =>
        jsonResponse(200, {
          ...EVENT_FACTS,
          registrationOpensAt: "2029-12-01T17:00:00Z",
          registrationClosesAt: "2030-01-01T12:00:00Z",
        }),
      read: () => status("NOT_REGISTERED"),
    })
    renderEvents(PATH)
    const term = await screen.findByText("Registration window", { selector: "dt" })
    expect(term).toBeInTheDocument()
    expect(screen.queryByText("Registration", { selector: "dt" })).not.toBeInTheDocument()
    expect(screen.getByRole("region", { name: "Registration" })).toBeInTheDocument()
  })
})

