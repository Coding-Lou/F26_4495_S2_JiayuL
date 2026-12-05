import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildF, invalidateDecision, populateDecision } from "./sim-f-version-fencing"
import { defaults } from "./types"

const combos = ["on", "off"].flatMap((fence) => ["afterFence", "beforeFence"].map((resume) => ({ fence, resume })))

describe("Playground F — version fencing", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  it("mirrors the rc-populate / rc-invalidate decisions", () => {
    expect(populateDecision(1, 2, null)).toBe("STALE_VERSION")
    expect(populateDecision(1, 1, null)).toBe("STORED")
    expect(populateDecision(3, 2, null)).toBe("STORED_ADVANCED")
    expect(populateDecision(2, 2, 3)).toBe("SUPERSEDED")
    expect(populateDecision(2, null, null)).toBe("FENCE_MISSING")
    expect(invalidateDecision(2, 1, 1)).toEqual({ fence: 2, removed: true, result: "ADVANCED_REMOVED" })
    expect(invalidateDecision(2, 1, null).result).toBe("ADVANCED")
    expect(invalidateDecision(1, 2, null)).toEqual({ fence: 2, removed: false, result: "NOOP" })
  })

  it.each(combos)("fence $fence, resume $resume: invariants", ({ fence, resume }) => {
    const frames = buildF({ fence, resume })
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i].state.t).toBeGreaterThanOrEqual(frames[i - 1].state.t)
      // the fence is monotonic
      if (fence === "on") expect(frames[i].state.l2.fence!).toBeGreaterThanOrEqual(frames[i - 1].state.l2.fence!)
    }
    const end = frames.at(-1)!.state
    const stale = (v: number | null) => v !== null && v < end.pg.revision
    if (fence === "on") {
      // with the fence on, the run never ends with stale data in L2 or L1
      expect(stale(end.l2.v)).toBe(false)
      expect(end.instances.some((x) => stale(x.l1))).toBe(false)
      // once the fence has advanced, L2 never holds anything below it
      for (const f of frames) if (f.state.l2.v !== null) expect(f.state.l2.v).toBeGreaterThanOrEqual(f.state.l2.fence!)
      if (resume === "afterFence") {
        expect(end.rejected).toContain("STALE_VERSION")
        expect(end.reader.returned).toBe(2)
      } else {
        // honest limit: inside the window the stale population is accepted, then removed by rc-invalidate
        expect(frames.some((f) => f.state.l2.v === 1 && f.state.pg.revision === 2)).toBe(true)
      }
    } else if (resume === "afterFence") {
      expect(stale(end.l2.v)).toBe(true)
    }
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = ["on", "off"].flatMap((fence) => ["afterFence", "beforeFence"].map((resume) => ({ fence, resume })))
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
