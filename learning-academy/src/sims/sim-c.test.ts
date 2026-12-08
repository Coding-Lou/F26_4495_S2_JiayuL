import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildC, MAX_ATTEMPTS, requiredIdle } from "./sim-c-stream-recovery"
import { defaults } from "./types"

const FAULTS = ["none", "crashBeforeFulfill", "crashAfterCommit", "permanentReject", "transientDb", "persistentError"]

describe("Playground C — Redis Stream recovery", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  for (const fault of FAULTS) {
    for (const entries of [1, 3, 6]) {
      it(`${fault}, ${entries} entr(ies): every entry ends acknowledged with exactly one outcome`, () => {
        const frames = buildC({ fault, entries })
        for (const f of frames) {
          const s = f.state
          // never acknowledged without a durable outcome first
          for (const e of s.entries.filter((x) => x.status === "acked")) {
            expect(s.rows.some((r) => r.user === e.user)).toBe(true)
          }
          // never two CONFIRMED rows for one user (fulfill is idempotent)
          for (const e of s.entries) expect(s.rows.filter((r) => r.user === e.user && r.status === "CONFIRMED").length).toBeLessThanOrEqual(1)
          // deliveries never exceed max-attempts
          for (const p of s.pel) expect(p.deliveries).toBeLessThanOrEqual(MAX_ATTEMPTS)
          // Redis counter and Postgres never disagree about the seats in use once settled per entry
          expect(s.counter + s.seatsTaken).toBeLessThanOrEqual(10)
          // time never goes backwards
        }
        for (let i = 1; i < frames.length; i++) expect(frames[i].state.t).toBeGreaterThanOrEqual(frames[i - 1].state.t)
        const end = frames.at(-1)!.state
        expect(end.pel).toEqual([])
        expect(end.entries.every((e) => e.status === "acked")).toBe(true)
        for (const e of end.entries) expect(end.rows.filter((r) => r.user === e.user).length).toBe(1)
        // seats are conserved: every admitted seat is either confirmed or released
        expect(end.counter + end.seatsTaken).toBe(10)
        if (fault === "persistentError") {
          expect(end.dlq).toHaveLength(1)
          expect(end.dlq[0].attempts).toBe(MAX_ATTEMPTS)
          expect(end.rows.find((r) => r.user === "u1")).toMatchObject({ status: "FAILED", reason: "PROCESSING_FAILED" })
        } else {
          expect(end.dlq).toHaveLength(0)
        }
        if (fault === "permanentReject") {
          expect(end.rows.every((r) => r.status === "FAILED" && r.reason === "CANCELLED")).toBe(true)
          expect(end.compensations).toBe(entries)
        }
        if (fault === "crashAfterCommit") {
          expect(end.entries[0].outcome).toBe("ALREADY_ACTIVE")
        }
      })
    }
  }

  it("retries are spaced by min-idle x deliveries (0, 30, 90, 180, 300 s)", () => {
    const end = buildC({ fault: "persistentError", entries: 2 }).at(-1)!.state
    expect(end.e1Deliveries.map((d) => d.t)).toEqual([0, 30, 90, 180, 300])
    expect(requiredIdle(9)).toBe(30 * MAX_ATTEMPTS)
  })

  it("a reclaim never happens before the idle threshold", () => {
    for (const fault of ["crashBeforeFulfill", "crashAfterCommit", "transientDb", "persistentError"]) {
      const frames = buildC({ fault, entries: 3 })
      for (let i = 1; i < frames.length; i++) {
        const before = frames[i - 1].state.pel.find((p) => p.id === frames[0].state.entries[0].id)
        const after = frames[i].state.pel.find((p) => p.id === frames[0].state.entries[0].id)
        if (before && after && after.deliveries > before.deliveries) {
          expect(frames[i].state.t - before.lastDelivery).toBeGreaterThanOrEqual(requiredIdle(before.deliveries))
        }
      }
    }
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = ["none", "crashBeforeFulfill", "crashAfterCommit", "permanentReject", "transientDb", "persistentError"].map((fault) => ({ fault, entries: 3 }))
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
