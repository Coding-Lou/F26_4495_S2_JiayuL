import { afterEach, describe, expect, it, vi } from "vitest"
import { apiEventReads } from "./apiEventReads"
import { EventReadsUnavailable, selectEventReads } from "./eventReads"

const PAGE = { page: 0, size: 20, scope: "upcoming" as const }

const ID = "11111111-1111-4111-8111-111111111111"

describe("adapter selection", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("is the API adapter without the flag", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "")
    expect(await selectEventReads()).toBe(apiEventReads)
  })

  it("ignores any value of the flag but \"true\"", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "1")
    expect(await selectEventReads()).toBe(apiEventReads)
  })

  it("is the API adapter when the flag is set outside development", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("DEV", false)
    expect(await selectEventReads()).toBe(apiEventReads)
  })

  it("uses the labelled fixtures only in development with the flag", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", `${ID}, not-an-id`)
    const reads = await selectEventReads()
    expect(reads).not.toBe(apiEventReads)
    expect(reads.notice).toMatch(/sample/i)

    const signal = new AbortController().signal
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })))
    const page = await reads.listEvents(PAGE, signal)
    expect(page.items.map((event) => event.id)).toEqual([ID])
    expect(page.totalItems).toBe(1)
    expect(page.items[0].title).toMatch(/^Sample event:/)
    expect(await reads.getEvent(ID, signal)).toMatchObject({ id: ID })
    expect(await reads.getEvent("22222222-2222-4222-8222-222222222222", signal)).toBeNull()
  })

  it("behaves like production, with a label, when the flag is on and no ids are set", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", "")
    const reads = await selectEventReads()
    expect(reads.notice).toMatch(/no sample event ids/i)
    await expect(reads.listEvents(PAGE, new AbortController().signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
  })

  it("fixtures never produce a registration status or a my-events list", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", ID)
    const reads = await selectEventReads()
    expect(Object.keys(reads).sort()).toEqual(
      ["getEvent", "listEvents", "listMyEvents", "notice"].sort(),
    )
    await expect(reads.listMyEvents(PAGE, new AbortController().signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
  })
})
