import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildD, expectedOriginLoads, split } from "./sim-d-cache-stampede"
import { defaults } from "./types"

const VARIANTS = ["uncached", "uncoalesced", "local", "distributed"]
const STATES = ["cold", "warm", "expired"]

describe("Playground D — cache stampede", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  it("origin loads follow the required formulas", () => {
    expect(expectedOriginLoads("uncached", "cold", 50, 3)).toBe(50)
    expect(expectedOriginLoads("uncached", "warm", 50, 3)).toBe(50)
    expect(expectedOriginLoads("uncoalesced", "cold", 50, 3)).toBe(50)
    expect(expectedOriginLoads("local", "cold", 50, 3)).toBe(3)
    expect(expectedOriginLoads("local", "cold", 2, 3)).toBe(2)
    expect(expectedOriginLoads("distributed", "cold", 200, 3)).toBe(1)
    for (const v of ["uncoalesced", "local", "distributed"]) expect(expectedOriginLoads(v, "warm", 120, 2)).toBe(0)
  })

  for (const variant of VARIANTS) {
    for (const cacheState of STATES) {
      for (const [readers, instances, delay] of [[1, 1, 20], [60, 3, 120], [200, 2, 1000], [2, 3, 300]] as const) {
        it(`${variant}/${cacheState} readers=${readers} instances=${instances}: final origin loads match`, () => {
          const frames = buildD({ variant, cacheState, readers, instances, delay })
          const end = frames.at(-1)!.state
          expect(end.originLoads).toBe(expectedOriginLoads(variant, cacheState, readers, instances))
          // every reader is served exactly once, by some layer
          const served = end.instances.reduce((a, x) => a + x.served.l1 + x.served.l2 + x.served.origin + x.served.coalesced, 0)
          expect(served).toBe(readers)
          // the distributed lock is never held by two owners and is released at the end
          expect(end.redis.lock).toBeNull()
          for (const f of frames) expect(f.state.instances.filter((x) => x.role === "dist-leader").length).toBeLessThanOrEqual(1)
          // the counter never decreases and never exceeds readers
          for (let i = 1; i < frames.length; i++) expect(frames[i].state.originLoads).toBeGreaterThanOrEqual(frames[i - 1].state.originLoads)
          expect(end.originLoads).toBeLessThanOrEqual(readers)
          if (variant !== "uncached" && cacheState !== "warm") expect(end.redis.data).toBe("v7")
        })
      }
    }
  }

  it("readers are split round-robin and never lost", () => {
    expect(split(10, 3)).toEqual([4, 3, 3])
    expect(split(1, 3)).toEqual([1, 0, 0])
    expect(split(200, 3).reduce((a, b) => a + b, 0)).toBe(200)
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = ["uncached", "uncoalesced", "local", "distributed"].flatMap((variant) => ["cold", "warm", "expired"].map((cacheState) => ({ variant, cacheState, readers: 60, instances: 3, delay: 120 })))
    for (const params of sets) {
      const frames = sim.build(params)
      frames.forEach((frame, index) => {
        const { unmount, container } = render(createElement(LangProvider, null, createElement(sim.View, { frame, index, frames, params })))
        expect(container.textContent?.length).toBeGreaterThan(0)
        unmount()
      })
    }
  })
})
