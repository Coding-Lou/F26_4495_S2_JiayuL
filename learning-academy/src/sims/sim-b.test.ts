import { describe, expect, it } from "vitest"
import { createElement } from "react"
import { render } from "@testing-library/react"
import { LangProvider } from "../i18n/lang"
import type { ParamValues } from "./types"
import sim, { buildB, makeRequests } from "./sim-b-redis-lua"
import { defaults } from "./types"

const combos: [number, number, number][] = [[2, 1, 0], [8, 3, 2], [30, 10, 5], [5, 10, 3], [30, 1, 5], [3, 2, 5]]

describe("Playground B — Redis Lua admission", () => {
  it("builds with the defaults", () => {
    expect(sim.build(defaults(sim.params)).length).toBeGreaterThan(2)
  })

  it.each(combos)("Lua: users=%i seats=%i repeats=%i never oversells and never admits a user twice", (users, seats, repeats) => {
    const frames = buildB({ variant: "lua", users, seats, repeats })
    for (const f of frames) {
      const s = f.state
      expect(s.counter).toBeGreaterThanOrEqual(0)
      expect(s.stream.length).toBeLessThanOrEqual(seats)
      expect(new Set(s.stream.map((e) => e.user)).size).toBe(s.stream.length)
      expect(new Set(s.admitted).size).toBe(s.admitted.length)
      expect(s.counter + s.admitted.length).toBe(seats)
      expect(s.seatsTaken).toBeLessThanOrEqual(seats)
      // the script lock is held by at most one request at a time
      expect(s.inflight.length).toBe(0)
    }
    const end = frames.at(-1)!.state
    expect(end.stream.length).toBe(Math.min(seats, users))
    const confirmed = end.rows.filter((r) => r.status === "CONFIRMED")
    expect(confirmed.length).toBe(Math.min(seats, users))
    expect(end.rows.some((r) => r.status === "FAILED")).toBe(false)
    expect(end.stream.every((e) => e.state === "acked")).toBe(true)
    // every request got a real code from admit-group-event.lua
    expect(end.requests.every((q) => q.code !== undefined && q.code >= 0 && q.code <= 2)).toBe(true)
    // a repeated request of an admitted user is DUPLICATE (2), never a second admission
    for (const q of end.requests.filter((x) => x.repeat)) {
      if (end.admitted.includes(q.user)) expect(q.code).toBe(2)
    }
  })

  it("Lua: one frame runs exactly one script (requests never interleave)", () => {
    const frames = buildB({ variant: "lua", users: 12, seats: 4, repeats: 3 })
    let prevDone = 0
    for (const f of frames) {
      const done = f.state.requests.filter((q) => q.code !== undefined).length
      expect(done - prevDone).toBeLessThanOrEqual(1)
      prevDone = done
    }
  })

  it("naive: oversells in Redis, but PostgreSQL's conditional update keeps confirmed rows <= seats", () => {
    const frames = buildB({ variant: "naive", users: 8, seats: 2, repeats: 1 })
    const admissionDone = frames.find((f) => f.phase === "admission done")!.state
    expect(admissionDone.stream.length).toBeGreaterThan(2)
    expect(admissionDone.counter).toBeLessThan(0)
    const end = frames.at(-1)!.state
    expect(end.rows.filter((r) => r.status === "CONFIRMED").length).toBeLessThanOrEqual(2)
    expect(end.rows.some((r) => r.status === "FAILED" && r.reason === "FULL")).toBe(true)
    // compensation never over-releases; a double admission of one user leaks a Redis seat
    expect(end.counter + end.seatsTaken).toBeLessThanOrEqual(2)
    const noDup = buildB({ variant: "naive", users: 8, seats: 2, repeats: 0 }).at(-1)!.state
    expect(noDup.counter + noDup.seatsTaken).toBe(2)
  })

  it("arrival order is deterministic and includes the requested repeats", () => {
    expect(makeRequests(5, 3)).toEqual(makeRequests(5, 3))
    expect(makeRequests(5, 3).filter((q) => q.repeat).length).toBe(3)
    expect(makeRequests(2, 0).length).toBe(2)
  })
  it("renders every frame without errors", () => {
    const sets: ParamValues[] = [{ variant: "lua", users: 8, seats: 3, repeats: 2 }, { variant: "naive", users: 30, seats: 2, repeats: 5 }]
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
