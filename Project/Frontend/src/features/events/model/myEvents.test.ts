import { describe, expect, it } from "vitest"
import type { MyEventRead } from "../hooks/useMyEventReads"
import type { MyEventRegistration, RegistrationStatus } from "../types/events"
import {
  rowsFromRegistrations,
  sessionCandidates,
  sessionRows,
  type SessionFacts,
} from "./myEvents"

const A = "aaaaaaaa-1111-4111-8111-111111111111"
const B = "bbbbbbbb-1111-4111-8111-111111111111"
const C = "cccccccc-1111-4111-8111-111111111111"
const NOW = Date.parse("2030-06-01T00:00:00Z")

function registration(
  eventId: string,
  overrides: Partial<MyEventRegistration> = {},
): MyEventRegistration {
  return {
    registrationId: null,
    eventId,
    eventTitle: `Title ${eventId.slice(0, 1)}`,
    eventStartsAt: "2030-07-01T10:00:00Z",
    eventEndsAt: "2030-07-01T12:00:00Z",
    eventStatus: "OPEN",
    registrationStatus: "CONFIRMED",
    registeredAt: "2030-05-01T00:00:00Z",
    ...overrides,
  }
}

const status = (value: RegistrationStatus): MyEventRead => ({
  kind: "status",
  status: value,
})

const NO_FACTS: SessionFacts = { facts: null, pending: false }

function rows(
  reads: Record<string, MyEventRead>,
  scope: "upcoming" | "past" | null,
  factsOf: (id: string) => SessionFacts = () => NO_FACTS,
) {
  return sessionRows({
    candidates: Object.keys(reads),
    reads: new Map(Object.entries(reads)),
    factsOf,
    scope,
    now: NOW,
  })
}

describe("rowsFromRegistrations", () => {
  it("maps the persisted states to words, and an unknown status to none", () => {
    const result = rowsFromRegistrations([
      registration(A),
      registration(B, { registrationStatus: "CANCELLED" }),
      registration(C, { registrationStatus: null }),
    ])
    expect(result.map((row) => row.state?.text ?? null)).toEqual([
      "Registered",
      "Registration cancelled",
      null,
    ])
    expect(result[0].facts).toMatchObject({ id: A, title: "Title a", status: "OPEN" })
    expect(result.every((row) => row.source === "registration")).toBe(true)
  })

  it("among inactive records of one event, shows the latest", () => {
    const result = rowsFromRegistrations([
      registration(A, { registrationStatus: "FAILED", registeredAt: "2030-05-01T00:00:00Z" }),
      registration(A, { registrationStatus: "CANCELLED", registeredAt: "2030-05-09T00:00:00Z" }),
    ])
    expect(result).toHaveLength(1)
    expect(result[0].state?.text).toBe("Registration cancelled")
  })

  it("keeps the server's order and shows the active record of an event with several", () => {
    const result = rowsFromRegistrations([
      registration(A, { registrationStatus: "CANCELLED", registeredAt: "2030-05-09T00:00:00Z" }),
      registration(B),
      registration(A, { registrationStatus: "CONFIRMED", registeredAt: "2030-05-01T00:00:00Z" }),
    ])
    expect(result.map((row) => row.eventId)).toEqual([A, B])
    expect(result[0].state?.text).toBe("Registered")
  })
})

describe("sessionCandidates", () => {
  it("leaves out the events the persisted list already shows, keeping the session order", () => {
    expect(sessionCandidates([C, A, B], [registration(A)])).toEqual([C, B])
  })

  it("still reads an event whose persisted record is cancelled or failed (a new request may be queued)", () => {
    expect(
      sessionCandidates(
        [A, B, C],
        [
          registration(A, { registrationStatus: "CANCELLED" }),
          registration(B, { registrationStatus: "FAILED" }),
          registration(C),
        ],
      ),
    ).toEqual([A, B])
  })

  it("is every session id when nothing is persisted", () => {
    expect(sessionCandidates([A, B], [])).toEqual([A, B])
  })
})

describe("sessionRows", () => {
  it("shows a queued or pending request in the upcoming view without any facts", () => {
    const result = rows({ [A]: status("QUEUED"), [B]: status("PENDING") }, "upcoming")
    expect(result.map((row) => row.state?.text)).toEqual(["Being processed", "Being processed"])
    expect(rows({ [A]: status("QUEUED") }, "past")).toEqual([])
  })

  it("never shows a not-registered, removed, or still-checking event", () => {
    expect(
      rows(
        { [A]: status("NOT_REGISTERED"), [B]: { kind: "gone" }, [C]: { kind: "pending" } },
        "upcoming",
      ),
    ).toEqual([])
  })

  it("never hides an unreadable event: it shows as 'Status unavailable' in the upcoming view", () => {
    const result = rows({ [A]: { kind: "failed" } }, "upcoming")
    expect(result).toHaveLength(1)
    expect(result[0].state).toBeNull()
    expect(rows({ [A]: { kind: "failed" } }, "past")).toEqual([])
  })

  it("places an active event outside the list by its dates", () => {
    const ended: SessionFacts = {
      facts: {
        id: A,
        title: "Ended",
        description: null,
        trailId: null,
        capacity: null,
        registeredCount: null,
        startsAt: "2030-05-01T10:00:00Z",
        endsAt: "2030-05-01T12:00:00Z",
        registrationOpensAt: null,
        registrationClosesAt: null,
        status: "COMPLETED",
      },
      pending: false,
    }
    const read = { [A]: status("CONFIRMED") }
    expect(rows(read, "upcoming", () => ended)).toEqual([])
    expect(rows(read, "past", () => ended)).toHaveLength(1)
    // Unknown dates are upcoming.
    expect(rows(read, "upcoming")).toHaveLength(1)
    expect(rows(read, "past")).toEqual([])
    // Not placed until the dates are known.
    expect(rows(read, "upcoming", () => ({ facts: null, pending: true }))).toEqual([])
  })

  it("in session-only mode every active event shows, whatever its dates", () => {
    const result = rows(
      { [A]: status("CONFIRMED"), [B]: status("QUEUED"), [C]: status("NOT_REGISTERED") },
      null,
    )
    expect(result.map((row) => row.eventId)).toEqual([A, B])
  })
})
