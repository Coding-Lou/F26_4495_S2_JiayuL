import { beforeEach, describe, expect, it } from "vitest"
import {
  clearSnapshots,
  dropSnapshot,
  freshSnapshot,
  recordSnapshot,
  SNAPSHOT_FRESH_MS,
} from "./snapshots"

const ID = "aaaaaaaa-1111-4111-8111-111111111111"

beforeEach(() => clearSnapshots())

describe("registration snapshots", () => {
  it("are fresh for five minutes and unknown afterwards", () => {
    recordSnapshot("s", ID, "CONFIRMED", 1000)
    expect(freshSnapshot("s", ID, 1000 + SNAPSHOT_FRESH_MS)).toBe("CONFIRMED")
    expect(freshSnapshot("s", ID, 1000 + SNAPSHOT_FRESH_MS + 1)).toBeNull()
  })

  it("belong to one subject", () => {
    recordSnapshot("s", ID, "CONFIRMED", 1000)
    expect(freshSnapshot("other", ID, 1000)).toBeNull()
    expect(freshSnapshot(null, ID, 1000)).toBeNull()
  })

  it("are dropped on a 404 and cleared with the session", () => {
    recordSnapshot("s", ID, "CONFIRMED", 1000)
    dropSnapshot("s", ID)
    expect(freshSnapshot("s", ID, 1000)).toBeNull()
    recordSnapshot("s", ID, "REVIEW", 1000)
    clearSnapshots()
    expect(freshSnapshot("s", ID, 1000)).toBeNull()
  })
})
