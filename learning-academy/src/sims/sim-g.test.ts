import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildG, L1_TTL_S, RECONCILE_MS, RELAY_MS } from "./sim-g-cross-instance"
import { defaults } from "./types"

const combos = [2, 3].flatMap((replicas) => ["none", "r2"].flatMap((missed) => ["reconciler", "ttl"].map((recovery) => ({ replicas, missed, recovery }))))

describe("Playground G — cross-instance invalidation", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  it.each(combos)("replicas=$replicas missed=$missed recovery=$recovery: invariants", ({ replicas, missed, recovery }) => {
    const frames = buildG({ replicas, missed, recovery })
    for (let i = 1; i < frames.length; i++) expect(frames[i].state.t).toBeGreaterThanOrEqual(frames[i - 1].state.t)
    for (const f of frames) {
      // the fence and the watermarks never go down; L2 never holds less than the fence
      for (const x of f.state.replicas) expect(x.watermark).toBeGreaterThanOrEqual(1)
      if (f.state.l2.v !== null) expect(f.state.l2.v).toBeGreaterThanOrEqual(f.state.l2.fence)
    }
    const end = frames.at(-1)!.state
    expect(end.replicas).toHaveLength(replicas)
    // eventually consistent: every L1 is empty or at the committed revision
    for (const x of end.replicas) expect(x.l1 === null || x.l1 === end.pgRevision).toBe(true)
    expect(end.outbox.every((o) => o.published)).toBe(true)
    const stale = end.replicas.reduce((a, x) => a + x.staleReads, 0)
    const window = end.staleUntil! - end.staleSince!
    if (missed === "none") {
      expect(stale).toBe(0)
      expect(window).toBeLessThanOrEqual(RELAY_MS / 1000 + 0.05)
    } else {
      expect(stale).toBeGreaterThan(0)
      // only the replica that missed the message ever serves stale data
      expect(end.replicas.filter((x) => x.staleReads > 0).map((x) => x.id)).toEqual([2])
      if (recovery === "reconciler") expect(window).toBeLessThanOrEqual(RECONCILE_MS / 1000)
      else expect(window).toBeLessThanOrEqual(L1_TTL_S)
    }
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = ["none", "r2"].flatMap((missed) => ["reconciler", "ttl"].map((recovery) => ({ replicas: 3, missed, recovery })))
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
