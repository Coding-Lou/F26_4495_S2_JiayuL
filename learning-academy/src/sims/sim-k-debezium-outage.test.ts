import { describe, expect, it } from "vitest"
import { buildOutageFrames, alertConditions, retainedOf, lagOf, CAP_MIB, CRIT_RATIO, WARN_RATIO } from "./sim-k-debezium-outage"

describe("K: Debezium outage invariants", () => {
  const outages = [0, 1, 2, 5, 10, 16, 17, 20, 30, 40]
  for (const outage of outages) for (let rate = 8; rate <= 128; rate += 24) {
    it(`outage=${outage} rate=${rate}`, () => {
      const frames = buildOutageFrames(outage, rate)
      const last = frames.at(-1)!.state
      // the slot is invalidated exactly when the retained WAL during the outage passes the 2 GB cap
      const invalidates = outage * rate > CAP_MIB && Math.floor(CAP_MIB / rate) + 2 <= outage
      const everUnreserved = frames.some((f) => f.state.walStatus === "unreserved")
      expect(everUnreserved).toBe(outage * rate > CAP_MIB)

      for (let i = 0; i < frames.length; i++) {
        const s = frames[i].state
        expect(retainedOf(s)).toBeGreaterThanOrEqual(0)
        expect(lagOf(s)).toBeGreaterThanOrEqual(0)
        expect(s.confirmedMiB).toBeLessThanOrEqual(s.writeMiB)
        expect(s.deliveredEvents).toBeLessThanOrEqual(s.committedEvents)
        // an alert only fires while its condition holds
        const cond = alertConditions(s)
        for (const a of s.alerts) if (a.state === "firing") expect(cond[a.id]).toBe(true)
        // the critical retained-WAL alert fires only after the ratio stayed >= 50 % for 1 minute (2 steps)
        const crit = s.alerts.find((a) => a.id === "crit")!
        if (crit.state === "firing") {
          const recent = s.history.slice(-3)
          expect(recent.length).toBe(3)
          for (const h of recent) expect(h.retained / CAP_MIB).toBeGreaterThanOrEqual(CRIT_RATIO)
        }
        // the confirmed position never moves while the connector is not running
        if (i > 0 && frames[i - 1].state.connector !== "RUNNING" && s.connector !== "RUNNING") {
          expect(s.confirmedMiB).toBe(frames[i - 1].state.confirmedMiB)
        }
        expect(frames[i].caption.en.trim()).not.toBe("")
        expect(frames[i].caption.zh.trim()).not.toBe("")
      }

      // retained WAL grows every outage step until the slot is lost
      const down = frames.filter((f) => f.phase.startsWith("down "))
      expect(down.length).toBe(outage)
      for (let i = 1; i < down.length; i++) {
        if (down[i].state.walStatus === "lost") break
        expect(retainedOf(down[i].state)).toBeGreaterThan(retainedOf(down[i - 1].state))
      }

      if (last.walStatus === "lost") {
        expect(invalidates).toBe(true)
        expect(last.connector).toBe("FAILED")
        expect(last.deliveredEvents).toBeLessThan(last.committedEvents)
      } else {
        // clean recovery: drained, everything delivered, alerts resolved
        expect(last.connector).toBe("RUNNING")
        expect(lagOf(last)).toBe(0)
        expect(last.deliveredEvents).toBe(last.committedEvents)
        for (const a of last.alerts) expect(a.state).toBe("inactive")
      }

      // KafkaConnectorDown: pending at the stop, firing once the connector has been down for 30 s (one step)
      const downFired = frames.some((f) => f.state.alerts.find((a) => a.id === "down")!.state === "firing")
      expect(downFired).toBe(outage >= 1)
      // the warning fires whenever the ratio stays in [25 %, 50 %) for 3 consecutive steps
      const hist = last.history
      let run = 0, expectWarn = false
      for (const h of hist) { const q = h.retained / CAP_MIB; run = q >= WARN_RATIO && q < CRIT_RATIO ? run + 1 : 0; if (run >= 3) expectWarn = true }
      const warnFired = frames.some((f) => f.state.alerts.find((a) => a.id === "warn")!.state === "firing")
      expect(warnFired).toBe(expectWarn)
    })
  }
})

describe("view renders every frame", () => {
  it("renders the default scenario without errors", async () => {
    const { render } = await import("@testing-library/react")
    const { createElement } = await import("react")
    const { LangProvider } = await import("../i18n/lang")
    const { defaults } = await import("./types")
    const mod = await import("./sim-k-debezium-outage")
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
