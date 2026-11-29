import { afterEach, describe, expect, it, vi } from "vitest"
import {
  EventReadsUnavailable,
  productionEventReads,
  selectEventReads,
} from "./eventReads"

const ID = "11111111-1111-4111-8111-111111111111"

describe("the production adapter", () => {
  it("rejects every read with EventReadsUnavailable", async () => {
    const signal = new AbortController().signal
    await expect(productionEventReads.listEvents(signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
    await expect(productionEventReads.getEvent(ID, signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
    await expect(productionEventReads.listMyEvents(signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
  })

  it("makes no network request", async () => {
    const fake = vi.fn()
    vi.stubGlobal("fetch", fake)
    const signal = new AbortController().signal
    await productionEventReads.listEvents(signal).catch(() => undefined)
    await productionEventReads.getEvent(ID, signal).catch(() => undefined)
    await productionEventReads.listMyEvents(signal).catch(() => undefined)
    expect(fake).not.toHaveBeenCalled()
  })

  it("has no development notice", () => {
    expect(productionEventReads.notice).toBeUndefined()
  })
})

describe("adapter selection", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("is the production adapter without the flag", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "")
    expect(await selectEventReads()).toBe(productionEventReads)
  })

  it("ignores any value of the flag but \"true\"", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "1")
    expect(await selectEventReads()).toBe(productionEventReads)
  })

  it("is the production adapter when the flag is set outside development", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("DEV", false)
    expect(await selectEventReads()).toBe(productionEventReads)
  })

  it("uses the labelled fixtures only in development with the flag", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", `${ID}, not-an-id`)
    const reads = await selectEventReads()
    expect(reads).not.toBe(productionEventReads)
    expect(reads.notice).toMatch(/sample/i)

    const signal = new AbortController().signal
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { status: 200 })))
    const events = await reads.listEvents(signal)
    expect(events.map((event) => event.id)).toEqual([ID])
    expect(events[0].title).toMatch(/^Sample event:/)
    expect(await reads.getEvent(ID, signal)).toMatchObject({ id: ID })
    expect(await reads.getEvent("22222222-2222-4222-8222-222222222222", signal)).toBeNull()
  })

  it("behaves like production, with a label, when the flag is on and no ids are set", async () => {
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURES", "true")
    vi.stubEnv("VITE_GROUP_EVENTS_FIXTURE_IDS", "")
    const reads = await selectEventReads()
    expect(reads.notice).toMatch(/no sample event ids/i)
    await expect(reads.listEvents(new AbortController().signal)).rejects.toBeInstanceOf(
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
    await expect(reads.listMyEvents(new AbortController().signal)).rejects.toBeInstanceOf(
      EventReadsUnavailable,
    )
  })
})
