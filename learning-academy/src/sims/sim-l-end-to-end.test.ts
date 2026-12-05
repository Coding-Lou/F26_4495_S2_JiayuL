import { describe, expect, it } from "vitest"
import { buildEndToEndFrames, REG_PARTITION } from "./sim-l-end-to-end"
import { partitionForKey } from "./sim-h-kafka-partitions"

describe("L: end-to-end registration invariants", () => {
  for (const sc of [false, true]) for (const cd of [false, true]) for (const nc of [false, true]) {
    it(`streamCrash=${sc} connectDown=${cd} notifCrash=${nc}`, () => {
      const frames = buildEndToEndFrames(sc, cd, nc)
      const last = frames.at(-1)!.state
      // exactly-once business outcome everywhere, whatever failed
      expect(last.pg.registration).toBe("CONFIRMED")
      expect(last.pg.seatsTaken).toBe(16)
      expect(last.redis.seats).toBe(4)
      expect(last.redis.pel).toEqual([])
      expect(last.pg.outbox).toBe(1)
      expect(new Set(last.kafka.reg.map((x) => x.eventId)).size).toBe(1)
      expect(last.notif.inbox).toBe(1)
      expect(last.notif.intents).toBe(1)
      expect(last.notif.duplicates).toBe(nc ? 1 : 0)
      expect(last.kafka.regCommitted).toBe(18)

      // the synchronous part ends with 202 before PostgreSQL is touched
      const i202 = frames.findIndex((f) => f.state.http.status === 202)
      expect(i202).toBeGreaterThan(0)
      expect(frames[i202].state.pg.registration).toBe("none")
      expect(frames[i202].state.pg.outbox).toBe(0)
      expect(frames[i202].state.redis.stream.length).toBe(1)
      for (let i = 0; i <= i202; i++) expect(frames[i].state.zone).toBe("sync")
      const firstAsync = frames.findIndex((f) => f.state.zone.startsWith("async"))
      expect(firstAsync).toBeGreaterThan(i202)

      for (let i = 0; i < frames.length; i++) {
        const f = frames[i].state
        expect(f.source.trim()).not.toBe("")
        // outbox row count never exceeds one, and the outbox row exists whenever the registration is committed
        expect(f.pg.outbox).toBeLessThanOrEqual(1)
        if (f.pg.registration === "CONFIRMED") expect(f.pg.outbox).toBe(1)
        // the stream entry is acknowledged only after the registration committed
        if (i > 0 && frames[i - 1].state.redis.pel.length > 0 && f.redis.pel.length === 0) expect(f.pg.registration).toBe("CONFIRMED")
        // nothing reaches Kafka before the PostgreSQL commit
        if (f.kafka.reg.length) expect(f.pg.registration).toBe("CONFIRMED")
        // the Kafka offset is committed only after the downstream effect committed
        if (f.kafka.regCommitted > 17) expect(f.notif.intents).toBe(1)
        expect(frames[i].caption.en.trim()).not.toBe("")
        expect(frames[i].caption.zh.trim()).not.toBe("")
      }

      if (sc) expect(frames.some((f) => f.state.redis.pel.some((p) => p.deliveries === 2))).toBe(true)
      if (cd) expect(frames.some((f) => f.state.connect === "STOPPED" && f.state.pg.registration === "CONFIRMED" && f.state.kafka.reg.length === 0)).toBe(true)
      if (nc) expect(frames.some((f) => f.state.notif.down && f.state.notif.intents === 1 && f.state.kafka.regCommitted === 17)).toBe(true)
    })
  }

  it("routes the registration key with Kafka's partitioner over the 3 real partitions", () => {
    expect(REG_PARTITION).toBe(partitionForKey("22222222-2222-4222-8222-222222222222", 3))
    expect(REG_PARTITION).toBe(1)
  })
})

describe("view renders every frame", () => {
  it("renders the default scenario without errors", async () => {
    const { render } = await import("@testing-library/react")
    const { createElement } = await import("react")
    const { LangProvider } = await import("../i18n/lang")
    const { defaults } = await import("./types")
    const mod = await import("./sim-l-end-to-end")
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
