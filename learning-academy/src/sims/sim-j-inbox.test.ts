import { describe, expect, it } from "vitest"
import { buildInboxFrames } from "./sim-j-inbox"

const committedIntents = (s: { intents: { pending: boolean }[] }) => s.intents.filter((x) => !x.pending).length

describe("J: transactional inbox invariants", () => {
  for (let dup = 0; dup <= 5; dup++) for (const crash of ["none", "before-commit", "after-commit"]) for (const mode of ["INBOX", "UNSAFE_NO_INBOX"]) {
    it(`duplicates=${dup} crash=${crash} mode=${mode}`, () => {
      const frames = buildInboxFrames(dup, crash, mode)
      const s = frames.at(-1)!.state
      // every record ends acknowledged
      expect(s.committed).toBe(41 + dup + 1)
      // the projection is one row at version 1 in both modes (aggregate_version guard)
      expect(s.projection).toMatchObject({ status: "CONFIRMED", version: 1, pending: false })
      const redeliveries = crash === "none" ? 0 : 1
      if (mode === "INBOX") {
        expect(s.inbox.length).toBe(1)
        expect(committedIntents(s)).toBe(1)
        expect(s.counters.processed).toBe(1)
        // a crash before commit is retried as a first delivery, after commit as a duplicate
        expect(s.counters.duplicate).toBe(dup + (crash === "after-commit" ? 1 : 0))
      } else {
        expect(s.inbox.length).toBe(0)
        // every committed delivery adds an unsafe intent
        expect(committedIntents(s)).toBe(1 + dup + (crash === "after-commit" ? 1 : 0))
      }
      // total deliveries = records + redelivery after the crash
      expect(Object.values(s.attempts).reduce((a, b) => a + b, 0)).toBe(dup + 1 + redeliveries)
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i].state
        // the committed offset only moves after a committed transaction
        if (i > 0 && f.committed > frames[i - 1].state.committed) expect(frames[i - 1].state.tx?.state).toBe("committed")
        // in INBOX mode no frame ever shows more than one committed effect
        if (mode === "INBOX") expect(committedIntents(f)).toBeLessThanOrEqual(1)
        expect(frames[i].caption.en.trim()).not.toBe("")
        expect(frames[i].caption.zh.trim()).not.toBe("")
      }
      // a crash before commit leaves nothing committed in the database
      if (crash === "before-commit") {
        const rb = frames.find((f) => f.phase === "crash before commit")!.state
        expect(rb.tx?.state).toBe("rolled back")
        expect(committedIntents(rb)).toBe(0)
        expect(rb.inbox.length).toBe(0)
        expect(rb.projection).toBeNull()
        expect(rb.committed).toBe(41)
      }
      // a crash after commit keeps the effect but not the offset
      if (crash === "after-commit") {
        const c = frames.find((f) => f.phase === "crash after commit")!.state
        expect(committedIntents(c)).toBe(1)
        expect(c.committed).toBe(41)
      }
    })
  }
})

describe("view renders every frame", () => {
  it("renders the default scenario without errors", async () => {
    const { render } = await import("@testing-library/react")
    const { createElement } = await import("react")
    const { LangProvider } = await import("../i18n/lang")
    const { defaults } = await import("./types")
    const mod = await import("./sim-j-inbox")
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
