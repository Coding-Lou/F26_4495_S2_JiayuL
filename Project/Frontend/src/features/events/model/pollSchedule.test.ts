import { describe, expect, it } from "vitest"
import { nextPollStep, POLL_BUDGET_MS, pollDelayMs } from "./pollSchedule"

describe("the polling schedule", () => {
  it("reads at 1.0 s, then waits 1.5 to 4.5 s in half-second steps, then 5.0 s", () => {
    const delays = Array.from({ length: 12 }, (_, index) => pollDelayMs(index))
    expect(delays).toEqual([
      1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 5000, 5000, 5000,
    ])
  })

  it("never waits longer than 5 s", () => {
    expect(pollDelayMs(1000)).toBe(5000)
  })

  it("plans a normal step while the budget lasts", () => {
    expect(nextPollStep(0, 0)).toEqual({ waitMs: 1000, final: false })
    expect(nextPollStep(8, 30_000)).toEqual({ waitMs: 5000, final: false })
  })

  it("makes the last wait the rest of the budget and marks the read final", () => {
    expect(nextPollStep(9, POLL_BUDGET_MS - 3000)).toEqual({ waitMs: 3000, final: true })
    expect(nextPollStep(9, POLL_BUDGET_MS)).toEqual({ waitMs: 0, final: true })
    expect(nextPollStep(9, POLL_BUDGET_MS + 500)).toEqual({ waitMs: 0, final: true })
  })

  it("the whole run is 60 s of visible time", () => {
    expect(POLL_BUDGET_MS).toBe(60_000)
  })
})
