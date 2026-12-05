import { describe, expect, it } from "vitest"
import { buildDualWriteFrames } from "./sim-i-dual-write-outbox"

describe("I: dual write versus outbox invariants", () => {
  for (let n = 3; n <= 8; n++) for (const crash of ["none", "after-commit", "during-publish", "kafka-down"]) for (let down = 1; down <= 4; down++) {
    if (crash !== "kafka-down" && down > 1) continue
    it(`n=${n} ${crash} down=${down}`, () => {
      const frames = buildDualWriteFrames(n, crash, down)
      const s = frames.at(-1)!.state
      const k = Math.ceil(n / 2)
      const expectedLost = crash === "none" ? 0 : crash === "kafka-down" ? Math.min(n, k + down - 1) - k + 1 : 1
      // both lanes commit every change
      expect(s.unsafe.committed.length).toBe(n)
      expect(s.outbox.committed.length).toBe(n)
      expect(s.outbox.outbox.length).toBe(n)
      // unsafe: published + lost = committed, never duplicates
      expect(s.unsafe.lost.length).toBe(expectedLost)
      expect(s.unsafe.kafka.length + s.unsafe.lost.length).toBe(n)
      expect(new Set(s.unsafe.kafka.map((x) => x.id)).size).toBe(s.unsafe.kafka.length)
      // outbox: never loses; every committed change published at least once
      expect(s.outbox.lost).toEqual([])
      expect(new Set(s.outbox.kafka.map((x) => x.id))).toEqual(new Set(s.outbox.committed.map((x) => x.id)))
      expect(s.outbox.confirmed).toBe(s.outbox.wal.length)
      // duplicates only when the publisher crashes mid-publish
      expect(s.outbox.kafka.length - n).toBe(crash === "during-publish" ? 1 : 0)
      // per frame: the outbox lane never publishes an uncommitted change, and Kafka order = commit order
      for (const f of frames) {
        const ids = f.state.outbox.kafka.filter((x) => !x.duplicate).map((x) => Number(x.id.slice(1)))
        expect(ids).toEqual([...ids].sort((a, b) => a - b))
        for (const x of f.state.outbox.kafka) expect(f.state.outbox.committed.some((c) => c.id === x.id)).toBe(true)
        if (!f.state.kafkaUp) expect(f.state.outbox.kafka.length).toBeLessThanOrEqual(f.state.outbox.confirmed + 1)
        expect(f.caption.en.trim()).not.toBe("")
        expect(f.caption.zh.trim()).not.toBe("")
      }
    })
  }

  it("while Kafka is down the outbox retains events in the WAL instead of losing them", () => {
    const frames = buildDualWriteFrames(6, "kafka-down", 3)
    const during = frames.filter((f) => !f.state.kafkaUp)
    expect(during.length).toBeGreaterThan(0)
    expect(Math.max(...during.map((f) => f.state.outbox.wal.length - f.state.outbox.confirmed))).toBe(3)
  })
})

describe("view renders every frame", () => {
  it("renders the default scenario without errors", async () => {
    const { render } = await import("@testing-library/react")
    const { createElement } = await import("react")
    const { LangProvider } = await import("../i18n/lang")
    const { defaults } = await import("./types")
    const mod = await import("./sim-i-dual-write-outbox")
    const s = mod.default
    const params = defaults(s.params)
    const frames = s.build(params)
    frames.forEach((frame, index) => {
      const { unmount, container } = render(createElement(LangProvider, null, createElement(s.View, { frame, index, frames, params })))
      expect(container.textContent?.length).toBeGreaterThan(0)
      unmount()
    })
  })
})
