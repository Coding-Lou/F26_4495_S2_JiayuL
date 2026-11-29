import { describe, expect, it } from "vitest"
import {
  clearEventIds,
  EVENT_SESSION_KEY,
  forgetEventId,
  MAX_SESSION_EVENTS,
  readEventIds,
  recordEventId,
} from "./eventSession"

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`
const stored = () => window.sessionStorage.getItem(EVENT_SESSION_KEY)

describe("the event session list", () => {
  it("holds only version, owner, and ids", () => {
    recordEventId("owner-1", ID(1))
    expect(JSON.parse(stored() as string)).toEqual({
      v: 1,
      owner: "owner-1",
      ids: [ID(1)],
    })
  })

  it("puts the most recently touched id first and lowercases", () => {
    recordEventId("owner-1", ID(1))
    recordEventId("owner-1", ID(2))
    recordEventId("owner-1", ID(1).toUpperCase())
    expect(readEventIds("owner-1")).toEqual([ID(1), ID(2)])
  })

  it("keeps at most 20 ids, dropping the least recently touched", () => {
    for (let n = 1; n <= MAX_SESSION_EVENTS + 5; n += 1) {
      recordEventId("owner-1", ID(n))
    }
    const ids = readEventIds("owner-1")
    expect(ids).toHaveLength(MAX_SESSION_EVENTS)
    expect(ids[0]).toBe(ID(MAX_SESSION_EVENTS + 5))
    expect(ids).not.toContain(ID(1))
  })

  it("is read only for its owner, and another owner's list is discarded whole", () => {
    recordEventId("owner-1", ID(1))
    expect(readEventIds("owner-2")).toEqual([])
    expect(stored()).toBeNull()
    expect(readEventIds("owner-1")).toEqual([])
  })

  it("is never written without an owner", () => {
    recordEventId(null, ID(1))
    recordEventId("", ID(1))
    expect(stored()).toBeNull()
    expect(readEventIds(null)).toEqual([])
  })

  it("never stores something that is not an event id", () => {
    recordEventId("owner-1", "mine")
    recordEventId("owner-1", "../etc")
    expect(stored()).toBeNull()
  })

  it.each([
    ["not JSON", "{nope"],
    ["an array", "[]"],
    ["another version", JSON.stringify({ v: 2, owner: "owner-1", ids: [] })],
    ["a bad id", JSON.stringify({ v: 1, owner: "owner-1", ids: ["x"] })],
    ["no ids", JSON.stringify({ v: 1, owner: "owner-1" })],
  ])("discards a value that is %s and removes the key", (_name, raw) => {
    window.sessionStorage.setItem(EVENT_SESSION_KEY, raw)
    expect(readEventIds("owner-1")).toEqual([])
    expect(stored()).toBeNull()
  })

  it("forgets one id, and removes the key with the last", () => {
    recordEventId("owner-1", ID(1))
    recordEventId("owner-1", ID(2))
    forgetEventId("owner-1", ID(1))
    expect(readEventIds("owner-1")).toEqual([ID(2)])
    forgetEventId("owner-1", ID(2))
    expect(stored()).toBeNull()
  })

  it("is cleared by sign-out", () => {
    recordEventId("owner-1", ID(1))
    clearEventIds()
    expect(stored()).toBeNull()
  })

  it("keeps no token, status, or title anywhere in storage", () => {
    recordEventId("owner-1", ID(1))
    expect(Object.keys(JSON.parse(stored() as string)).sort()).toEqual(["ids", "owner", "v"])
  })
})
