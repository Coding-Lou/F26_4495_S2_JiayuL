import { describe, expect, it } from "vitest"
import sim, { buildKafkaFrames, murmur2, partitionForKey, rangeAssign } from "./sim-h-kafka-partitions"
import { defaults } from "./types"

const enc = (s: string) => new TextEncoder().encode(s)

describe("H: murmur2 port matches kafka-clients", () => {
  it("reproduces Kafka's reference values", () => {
    // Values printed by org.apache.kafka.common.utils.Utils (kafka-clients 4.2.1) through jshell.
    expect(murmur2(enc("21"))).toBe(-973932308)
    expect(murmur2(enc("foobar"))).toBe(-790332482)
    expect(partitionForKey("a1b2", 5)).toBe(3)
    expect(partitionForKey("reg-1", 5)).toBe(3)
    expect(partitionForKey("22222222-2222-4222-8222-222222222222", 3)).toBe(1)
  })
})

describe("H: RangeAssignor", () => {
  it("gives contiguous ranges, extras to the first members, nothing beyond the partition count", () => {
    expect(rangeAssign(3, ["C1", "C2"])).toEqual({ C1: [0, 1], C2: [2] })
    expect(rangeAssign(2, ["C1", "C2", "C3"])).toEqual({ C1: [0], C2: [1], C3: [] })
    for (let p = 1; p <= 6; p++) for (let c = 1; c <= 6; c++) {
      const a = rangeAssign(p, Array.from({ length: c }, (_, i) => `C${i + 1}`))
      const all = Object.values(a).flat().sort((x, y) => x - y)
      expect(all).toEqual(Array.from({ length: p }, (_, i) => i))
      expect(Object.values(a).filter((x) => x.length === 0).length).toBe(Math.max(0, c - p))
    }
  })
})

describe("H: invariants across parameters", () => {
  const modes = ["aggregate", "same", "null"]
  for (let P = 1; P <= 6; P++) for (let C = 1; C <= 6; C++) for (const mode of modes) for (const failure of [false, true]) {
    it(`P=${P} C=${C} ${mode} failure=${failure}`, () => {
      const frames = buildKafkaFrames(P, C, mode, failure)
      const last = frames[frames.length - 1].state
      // every record is processed and committed
      for (const p of last.partitions) expect(p.committed).toBe(p.log.length)
      expect(last.partitions.reduce((n, p) => n + p.log.length, 0)).toBe(8)
      // exactly one effect per record; duplicates only with a failure
      expect(last.effects).toBe(8)
      expect(last.duplicatesSkipped).toBe(failure ? 1 : 0)
      // keyed modes keep per-key order
      if (mode !== "null") expect(last.orderViolations).toEqual([])
      if (mode === "same") expect(last.partitions.filter((p) => p.log.length > 0).length).toBe(1)
      // committed offsets never decrease; each partition has at most one live owner
      for (let i = 1; i < frames.length; i++) {
        frames[i].state.partitions.forEach((p, j) => expect(p.committed).toBeGreaterThanOrEqual(frames[i - 1].state.partitions[j].committed))
        for (const p of frames[i].state.partitions) {
          if (p.owner) expect(frames[i].state.consumers.find((c) => c.id === p.owner)!.alive).toBe(true)
        }
      }
      // idle consumers when consumers > partitions (right after the first assignment)
      const assigned = frames.find((f) => f.phase === "assign")!.state
      expect(assigned.consumers.filter((c) => c.parts.length === 0).length).toBe(Math.max(0, C - P))
      for (const f of frames) { expect(f.caption.en.trim()).not.toBe(""); expect(f.caption.zh.trim()).not.toBe("") }
    })
  }

  it("the real default scenario uses events.Registration with 3 partitions", () => {
    const d = defaults(sim.params)
    expect(d.partitions).toBe(3)
    const frames = sim.build(d)
    expect(frames[0].caption.en).toContain("events.Registration")
  })

  it("a null key can break per-key order for some configuration", () => {
    let found = false
    for (let P = 2; P <= 6 && !found; P++) for (let C = 1; C <= 6 && !found; C++) {
      if (buildKafkaFrames(P, C, "null", false).at(-1)!.state.orderViolations.length) found = true
    }
    expect(found).toBe(true)
  })
})

describe("view renders every frame", () => {
  it("renders the default scenario without errors", async () => {
    const { render } = await import("@testing-library/react")
    const { createElement } = await import("react")
    const { LangProvider } = await import("../i18n/lang")
    const { defaults } = await import("./types")
    const mod = await import("./sim-h-kafka-partitions")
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
