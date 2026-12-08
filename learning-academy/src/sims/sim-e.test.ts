import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildE } from "./sim-e-lock-expiration"
import { defaults } from "./types"

const combos = ["unsafe", "cas", "fenced"].flatMap((variant) => ["after", "before"].map((timing) => ({ variant, timing })))

describe("Playground E — lock expiration", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  it.each(combos)("$variant / B finishes $timing: invariants", ({ variant, timing }) => {
    const frames = buildE({ variant, timing })
    for (let i = 1; i < frames.length; i++) expect(frames[i].state.t).toBeGreaterThanOrEqual(frames[i - 1].state.t)
    for (const f of frames) {
      // the lock key exists only before its PX deadline
      if (f.state.lock.expiresAt !== null) expect(f.state.t).toBeLessThan(f.state.lock.expiresAt)
      // the fence never goes down
      expect(f.state.l2.fence).toBeGreaterThanOrEqual(1)
    }
    const end = frames.at(-1)!.state
    if (variant === "fenced") {
      // the paused leader never writes and never deletes a lock it does not own
      expect(end.staleWrites).toBe(0)
      expect(end.foreignDeletes).toBe(0)
      expect(end.l2.v).toBe(end.pgRevision)
      for (const f of frames) expect(f.state.l2.v === null || f.state.l2.v >= f.state.l2.fence).toBe(true)
    } else {
      expect(end.staleWrites).toBe(1)
    }
    if (variant === "cas") expect(end.foreignDeletes).toBe(0)
    if (variant === "unsafe" && timing === "after") expect(end.foreignDeletes).toBe(1)
    // B finishing before A resumes leaves the naive variants permanently stale
    if (variant !== "fenced" && timing === "before") expect(end.l2.v).toBeLessThan(end.pgRevision)
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = ["unsafe", "cas", "fenced"].flatMap((variant) => ["after", "before"].map((timing) => ({ variant, timing })))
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
