import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPoller } from "./poller"

let hidden = false

function setHidden(next: boolean) {
  hidden = next
  document.dispatchEvent(new Event("visibilitychange"))
}

type Read = { at: number; final: boolean; signal: AbortSignal }

function makePoller(options: { goOn?: () => boolean; duration?: number } = {}) {
  const reads: Read[] = []
  const poller = createPoller({
    read: async (signal, final) => {
      reads.push({ at: Date.now(), final, signal })
      if (options.duration !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.duration))
      }
      return options.goOn?.() ?? true
    },
    isHidden: () => hidden,
  })
  return { poller, reads }
}

describe("a poll run", () => {
  beforeEach(() => {
    hidden = false
    vi.useFakeTimers()
    vi.setSystemTime(0)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("reads at 1.0 s and then on the growing schedule", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    await vi.advanceTimersByTimeAsync(999)
    expect(reads).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads.map((read) => read.at)).toEqual([1000])

    await vi.advanceTimersByTimeAsync(1500)
    await vi.advanceTimersByTimeAsync(2000)
    await vi.advanceTimersByTimeAsync(2500)
    expect(reads.map((read) => read.at)).toEqual([1000, 2500, 4500, 7000])
    poller.stop()
  })

  it("has one read in flight at a time: the next wait starts when the read settles", async () => {
    const { poller, reads } = makePoller({ duration: 4000 })
    poller.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toHaveLength(1)
    // The first read takes 4 s; the 1.5 s wait only starts after it.
    await vi.advanceTimersByTimeAsync(4000 + 1499)
    expect(reads).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(reads).toHaveLength(2)
    poller.stop()
  })

  it("makes a final read when the 60 s budget ends, then stops by itself", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    await vi.advanceTimersByTimeAsync(60_000)
    const last = reads[reads.length - 1]
    expect(last.final).toBe(true)
    expect(last.at).toBe(60_000)
    expect(reads.filter((read) => read.final)).toHaveLength(1)
    expect(poller.running).toBe(false)

    const count = reads.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads).toHaveLength(count)
  })

  it("never sends another read after the machine says stop", async () => {
    let goOn = true
    const { poller, reads } = makePoller({ goOn: () => goOn })
    poller.start()
    await vi.advanceTimersByTimeAsync(1000)
    goOn = false
    await vi.advanceTimersByTimeAsync(1500)
    expect(reads).toHaveLength(2)
    expect(poller.running).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads).toHaveLength(2)
  })

  it("stop aborts the read in flight and clears the timer", async () => {
    const { poller, reads } = makePoller({ duration: 10_000 })
    poller.start()
    await vi.advanceTimersByTimeAsync(1000)
    const inFlight = reads[0].signal
    expect(inFlight.aborted).toBe(false)

    poller.stop()
    expect(inFlight.aborted).toBe(true)
    expect(poller.running).toBe(false)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads).toHaveLength(1)
  })

  it("stop before the first read sends nothing at all", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    poller.stop()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(reads).toHaveLength(0)
  })

  it("is one loop: a second start does nothing", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    poller.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toHaveLength(1)
    poller.stop()
  })

  it("pauses while the tab is hidden, without counting the hidden time", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    await vi.advanceTimersByTimeAsync(1000)
    expect(reads).toHaveLength(1)

    setHidden(true)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(reads).toHaveLength(1)
    expect(poller.running).toBe(true)

    // One immediate read on return, then the schedule continues.
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toHaveLength(2)
    expect(reads[1].final).toBe(false)

    // The budget has only seen about 1 s: the run is nowhere near its end.
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads.every((read) => !read.final)).toBe(true)
    expect(poller.running).toBe(true)
    poller.stop()
  })

  it("a run that starts while hidden waits until the tab is shown", async () => {
    hidden = true
    const { poller, reads } = makePoller()
    poller.start()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(reads).toHaveLength(0)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toHaveLength(1)
    poller.stop()
  })

  it("stop removes its visibility listener", async () => {
    const { poller, reads } = makePoller()
    poller.start()
    poller.stop()
    setHidden(true)
    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads).toHaveLength(0)
  })
})
