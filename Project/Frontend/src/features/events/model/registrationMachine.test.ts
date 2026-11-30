import { describe, expect, it } from "vitest"
import type {
  CancelResult,
  JoinResult,
  ReadResult,
} from "../api/registration"
import type {
  RegistrationFailureReason,
  RegistrationStatus,
} from "../types/events"
import {
  initialModel,
  POLL_FAILURE_LIMIT,
  RECOVERY_DELAY_MS,
  transition,
  type Action,
  type Effect,
  type ReadOrigin,
  type RegistrationModel,
  type RegistrationState,
} from "./registrationMachine"

/** Runs actions in order and keeps every effect that was requested. */
function run(start: RegistrationModel, ...actions: Action[]) {
  let model = start
  const effects: Effect[] = []
  for (const action of actions) {
    const next = transition(model, action)
    model = next.model
    effects.push(...next.effects)
  }
  return { model, effects }
}

const status = (value: RegistrationStatus): ReadResult => ({
  kind: "status",
  status: value,
})
const failedRead = (cause: "timeout" | "network" | "service" = "network"): ReadResult => ({
  kind: "failed",
  cause,
  http: null,
  code: null,
})
const read = (origin: ReadOrigin, result: ReadResult): Action => ({
  type: "read-result",
  origin,
  result,
})
const join = (result: JoinResult): Action => ({ type: "join-result", result })
const uncertain = (
  cause: "timeout" | "network" | "service" | "unexpected",
  http: number | null = null,
  code: string | null = null,
): JoinResult => ({ kind: "uncertain", cause, http, code })
const cancelSent: CancelResult = { kind: "sent" }

const kindOf = (model: RegistrationModel) => model.state.kind

/** A model that has finished its first read with `value`. */
function afterFirstRead(value: RegistrationStatus | "unavailable") {
  return run(
    initialModel(),
    { type: "visit" },
    read("first", value === "unavailable" ? failedRead() : status(value)),
  ).model
}

/** Registering from a clean `not-registered`. */
function joining() {
  return run(afterFirstRead("NOT_REGISTERED"), { type: "register" }).model
}

/** Registered through a 202 and now polling. */
function processing() {
  return run(joining(), join({ kind: "queued" })).model
}

describe("the first read of a visit", () => {
  it("starts in checking and requests one read", () => {
    const { model, effects } = run(initialModel(), { type: "visit" })
    expect(kindOf(model)).toBe("checking")
    expect(effects).toContainEqual({ type: "read", origin: "first" })
  })

  it.each<[RegistrationStatus, RegistrationState["kind"]]>([
    ["CONFIRMED", "confirmed"],
    ["QUEUED", "processing"],
    ["PENDING", "processing"],
    ["REVIEW", "review"],
    ["WAITLISTED", "waitlisted"],
    ["NOT_REGISTERED", "not-registered"],
  ])("maps %s to %s", (backend, expected) => {
    expect(kindOf(afterFirstRead(backend))).toBe(expected)
  })

  it("starts polling for QUEUED and PENDING only, never for review or waitlisted", () => {
    const effectsFor = (value: RegistrationStatus) =>
      run(initialModel(), { type: "visit" }, read("first", status(value))).effects
    expect(effectsFor("QUEUED")).toContainEqual({ type: "start-poll" })
    expect(effectsFor("PENDING")).toContainEqual({ type: "start-poll" })
    for (const value of ["REVIEW", "WAITLISTED", "CONFIRMED", "NOT_REGISTERED"] as const) {
      expect(effectsFor(value)).not.toContainEqual({ type: "start-poll" })
    }
  })

  it("never labels QUEUED or PENDING as a waitlist", () => {
    expect(kindOf(afterFirstRead("QUEUED"))).not.toBe("waitlisted")
    expect(kindOf(afterFirstRead("PENDING"))).not.toBe("waitlisted")
  })

  it("records the id once, after a successful read", () => {
    const first = run(initialModel(), { type: "visit" }, read("first", status("CONFIRMED")))
    expect(first.effects).toContainEqual({ type: "record-id" })
    expect(first.model.recorded).toBe(true)

    const unreadable = run(initialModel(), { type: "visit" }, read("first", failedRead()))
    expect(unreadable.effects).not.toContainEqual({ type: "record-id" })
  })

  it("a 404 is event-not-found and forgets the id", () => {
    const { model, effects } = run(
      initialModel(),
      { type: "visit" },
      read("first", { kind: "not-found" }),
    )
    expect(kindOf(model)).toBe("event-not-found")
    expect(effects).toContainEqual({ type: "forget-id" })
  })

  it("a failed first read is status-unavailable, not unknown, and offers no Register", () => {
    const model = afterFirstRead("unavailable")
    expect(kindOf(model)).toBe("status-unavailable")
    const { effects, model: after } = run(model, { type: "register" })
    expect(kindOf(after)).toBe("status-unavailable")
    expect(effects).toEqual([])
  })

  it("does not offer Register while the first read is pending (D10)", () => {
    const { model, effects } = run(initialModel(), { type: "visit" }, { type: "register" })
    expect(kindOf(model)).toBe("checking")
    expect(effects).not.toContainEqual({ type: "join" })
  })

  it("Try again after a failed first read re-reads and maps the answer", () => {
    const retry = run(afterFirstRead("unavailable"), { type: "retry" })
    expect(retry.model.working).toBe(true)
    expect(retry.effects).toContainEqual({ type: "read", origin: "user" })

    const done = run(retry.model, read("user", status("NOT_REGISTERED")))
    expect(kindOf(done.model)).toBe("not-registered")
    expect(done.model.working).toBe(false)
  })
})

describe("join", () => {
  it("records the id before sending exactly one request", () => {
    const { model, effects } = run(afterFirstRead("NOT_REGISTERED"), { type: "register" })
    expect(kindOf(model)).toBe("joining")
    const types = effects.map((effect) => effect.type)
    expect(types.filter((type) => type === "join")).toHaveLength(1)
    expect(types.indexOf("record-id")).toBeLessThan(types.indexOf("join"))
  })

  it("ignores a second press while a join is in flight", () => {
    const { effects } = run(joining(), { type: "register" }, { type: "register" })
    expect(effects).toEqual([])
  })

  it("202 QUEUED is processing, never registered", () => {
    const { model, effects } = run(joining(), join({ kind: "queued" }))
    expect(kindOf(model)).toBe("processing")
    expect(effects).toContainEqual({ type: "start-poll" })
  })

  it.each<[RegistrationStatus, RegistrationState["kind"]]>([
    ["CONFIRMED", "confirmed"],
    ["QUEUED", "processing"],
    ["PENDING", "processing"],
    ["REVIEW", "review"],
    ["WAITLISTED", "waitlisted"],
  ])("200 with %s shows %s", (backend, expected) => {
    const { model } = run(joining(), join({ kind: "state", status: backend }))
    expect(kindOf(model)).toBe(expected)
  })

  it("200 with NOT_REGISTERED is treated as unknown and followed by one read", () => {
    const { model, effects } = run(
      joining(),
      join({ kind: "state", status: "NOT_REGISTERED" }),
    )
    expect(model.state).toMatchObject({ kind: "unknown", origin: "join", recovering: true })
    expect(effects).toContainEqual({ type: "schedule-recovery", delayMs: RECOVERY_DELAY_MS })
  })

  it.each(["FULL", "NOT_OPEN", "CLOSED", "CANCELLED"] as const)(
    "409 %s is a definitive refusal",
    (reason) => {
      const { model } = run(joining(), join({ kind: "refused", reason }))
      expect(model.state).toEqual({ kind: "rejected", reason })
    },
  )

  it("offers another join after FULL and NOT_OPEN only", () => {
    for (const reason of ["FULL", "NOT_OPEN"] as const) {
      const refused = run(joining(), join({ kind: "refused", reason })).model
      expect(run(refused, { type: "register" }).effects).toContainEqual({ type: "join" })
    }
    for (const reason of ["CLOSED", "CANCELLED"] as const) {
      const refused = run(joining(), join({ kind: "refused", reason })).model
      expect(run(refused, { type: "register" }).effects).toEqual([])
    }
  })

  it("404 EVENT_NOT_FOUND is event-not-found and forgets the id", () => {
    const { model, effects } = run(joining(), join({ kind: "not-found" }))
    expect(kindOf(model)).toBe("event-not-found")
    expect(effects).toContainEqual({ type: "forget-id" })
  })

  it.each([
    ["503 SEAT_COUNTER_NOT_READY", uncertain("service", 503, "SEAT_COUNTER_NOT_READY")],
    ["503 REDIS_ADMISSION_UNAVAILABLE", uncertain("service", 503, "REDIS_ADMISSION_UNAVAILABLE")],
    ["a timeout", uncertain("timeout")],
    ["a network error", uncertain("network")],
    ["an unmapped 4xx", uncertain("unexpected", 418, null)],
  ])("%s leaves the outcome unknown: not failure, not success, no second join", (_name, result) => {
    const { model, effects } = run(joining(), join(result))
    expect(model.state).toMatchObject({ kind: "unknown", origin: "join", recovering: true })
    expect(effects).toContainEqual({ type: "schedule-recovery", delayMs: RECOVERY_DELAY_MS })
    expect(effects).not.toContainEqual({ type: "join" })

    // Register is not offered until a read has succeeded.
    expect(run(model, { type: "register" }).effects).toEqual([])
  })

  it("after an uncertain join, the automatic read maps the answer", () => {
    const unknown = run(joining(), join(uncertain("timeout"))).model
    expect(kindOf(run(unknown, read("recovery", status("CONFIRMED"))).model)).toBe("confirmed")
    expect(kindOf(run(unknown, read("recovery", status("NOT_REGISTERED"))).model)).toBe(
      "not-registered",
    )
    const queued = run(unknown, read("recovery", status("QUEUED")))
    expect(kindOf(queued.model)).toBe("processing")
    expect(queued.effects).toContainEqual({ type: "start-poll" })
  })

  it("a failed recovery read stays unknown and asks the user to check", () => {
    const unknown = run(joining(), join(uncertain("service", 503))).model
    const { model } = run(unknown, read("recovery", failedRead("service")))
    expect(model.state).toMatchObject({ kind: "unknown", recovering: false })

    const checking = run(model, { type: "retry" })
    expect(checking.model.working).toBe(true)
    expect(checking.effects).toContainEqual({ type: "read", origin: "user" })
    // Still failing: still unknown, with the "still couldn't confirm" signal.
    const again = run(checking.model, read("user", failedRead()))
    expect(kindOf(again.model)).toBe("unknown")
    expect(again.model.signal?.kind).toBe("still-unconfirmed")
    // A success finally decides.
    expect(
      kindOf(run(checking.model, read("user", status("NOT_REGISTERED"))).model),
    ).toBe("not-registered")
  })

  it("a duplicate Check status press sends one read", () => {
    const unknown = run(
      joining(),
      join(uncertain("timeout")),
      read("recovery", failedRead()),
    ).model
    const { effects } = run(unknown, { type: "retry" }, { type: "retry" })
    expect(effects.filter((effect) => effect.type === "read")).toHaveLength(1)
  })

  it("a result for a join that is no longer in flight is ignored", () => {
    const { model, effects } = run(afterFirstRead("CONFIRMED"), join({ kind: "queued" }))
    expect(kindOf(model)).toBe("confirmed")
    expect(effects).toEqual([])
  })
})

describe("polling outcomes", () => {
  it("keeps processing while the backend still says QUEUED or PENDING", () => {
    for (const value of ["QUEUED", "PENDING"] as const) {
      const { model, effects } = run(processing(), read("poll", status(value)))
      expect(kindOf(model)).toBe("processing")
      expect(effects).toEqual([])
    }
  })

  it.each<[RegistrationStatus, RegistrationState["kind"]]>([
    ["CONFIRMED", "confirmed"],
    ["REVIEW", "review"],
    ["WAITLISTED", "waitlisted"],
  ])("polling reaches %s -> %s and stops", (backend, expected) => {
    const { model, effects } = run(processing(), read("poll", status(backend)))
    expect(kindOf(model)).toBe(expected)
    expect(effects).toContainEqual({ type: "stop-poll" })
  })

  it("NOT_REGISTERED after a queued request is not-completed, with Try again", () => {
    const { model, effects } = run(processing(), read("poll", status("NOT_REGISTERED")))
    expect(kindOf(model)).toBe("not-completed")
    expect(effects).toContainEqual({ type: "stop-poll" })
    expect(run(model, { type: "register" }).effects).toContainEqual({ type: "join" })
  })

  it("the final read, still queued, is processing-delayed (never failure)", () => {
    const { model, effects } = run(processing(), read("poll-final", status("QUEUED")))
    expect(kindOf(model)).toBe("processing-delayed")
    expect(effects).toContainEqual({ type: "stop-poll" })
  })

  it("three consecutive failed reads end in unknown with processing as last known", () => {
    let model = processing()
    for (let index = 1; index < POLL_FAILURE_LIMIT; index += 1) {
      const next = run(model, read("poll", failedRead()))
      expect(kindOf(next.model)).toBe("processing")
      model = next.model
    }
    const last = run(model, read("poll", failedRead()))
    expect(last.model.state).toMatchObject({
      kind: "unknown",
      origin: "poll",
      lastKnown: "processing",
      recovering: false,
    })
    expect(last.effects).toContainEqual({ type: "stop-poll" })
  })

  it("a success resets the failure count", () => {
    const model = run(
      processing(),
      read("poll", failedRead()),
      read("poll", failedRead()),
      read("poll", status("QUEUED")),
      read("poll", failedRead()),
      read("poll", failedRead()),
    ).model
    expect(kindOf(model)).toBe("processing")
  })

  it("a failed final read is processing-delayed, not failure", () => {
    const { model } = run(processing(), read("poll-final", failedRead()))
    expect(kindOf(model)).toBe("processing-delayed")
  })

  it("ignores a polling result once the state has moved on", () => {
    const confirmed = run(processing(), read("poll", status("CONFIRMED"))).model
    const { model, effects } = run(confirmed, read("poll", status("NOT_REGISTERED")))
    expect(kindOf(model)).toBe("confirmed")
    expect(effects).toEqual([])
  })

  it("404 while polling is event-not-found", () => {
    expect(
      kindOf(run(processing(), read("poll", { kind: "not-found" })).model),
    ).toBe("event-not-found")
  })

  it("Check again after the budget starts a new bounded poll when still queued", () => {
    const delayed = run(processing(), read("poll-final", status("QUEUED"))).model
    const retry = run(delayed, { type: "retry" })
    expect(retry.effects).toContainEqual({ type: "read", origin: "user" })

    const still = run(retry.model, read("user", status("QUEUED")))
    expect(kindOf(still.model)).toBe("processing")
    expect(still.effects).toContainEqual({ type: "start-poll" })
    expect(still.model.signal?.kind).toBe("no-change")

    const decided = run(retry.model, read("user", status("CONFIRMED")))
    expect(kindOf(decided.model)).toBe("confirmed")
  })

  it("review and waitlisted are refreshed by the user only", () => {
    for (const value of ["REVIEW", "WAITLISTED"] as const) {
      const model = afterFirstRead(value)
      const retry = run(model, { type: "retry" })
      expect(retry.effects).toContainEqual({ type: "read", origin: "user" })
      const same = run(retry.model, read("user", status(value)))
      expect(same.model.signal?.kind).toBe("no-change")
      expect(same.effects).not.toContainEqual({ type: "start-poll" })
    }
  })
})

describe("cancel", () => {
  const confirmed = () => afterFirstRead("CONFIRMED")

  it("is offered only from confirmed", () => {
    for (const value of ["NOT_REGISTERED", "QUEUED", "REVIEW", "WAITLISTED"] as const) {
      expect(kindOf(run(afterFirstRead(value), { type: "cancel-open" }).model)).not.toBe(
        "cancelling-confirm",
      )
    }
    expect(kindOf(run(confirmed(), { type: "cancel-open" }).model)).toBe("cancelling-confirm")
  })

  it("Keep returns to confirmed without a request", () => {
    const { model, effects } = run(confirmed(), { type: "cancel-open" }, { type: "cancel-keep" })
    expect(model.state).toEqual({ kind: "confirmed", notCancelled: false })
    expect(effects).toEqual([])
  })

  it("sends exactly one DELETE, however often confirm is pressed", () => {
    const { effects } = run(
      confirmed(),
      { type: "cancel-open" },
      { type: "cancel-confirm" },
      { type: "cancel-confirm" },
    )
    expect(effects.filter((effect) => effect.type === "cancel")).toHaveLength(1)
  })

  it("a 204 alone proves nothing: a status read decides", () => {
    const sent = run(
      confirmed(),
      { type: "cancel-open" },
      { type: "cancel-confirm" },
      { type: "cancel-result", result: cancelSent },
    )
    expect(kindOf(sent.model)).toBe("cancelling")
    expect(sent.effects).toContainEqual({ type: "read", origin: "post-cancel" })
  })

  const cancelling = () =>
    run(
      confirmed(),
      { type: "cancel-open" },
      { type: "cancel-confirm" },
      { type: "cancel-result", result: cancelSent },
    ).model

  it("NOT_REGISTERED after the read means cancelled", () => {
    const { model } = run(cancelling(), read("post-cancel", status("NOT_REGISTERED")))
    expect(kindOf(model)).toBe("not-registered")
    expect(model.signal?.kind).toBe("cancelled")
  })

  it("CONFIRMED after the read means the cancel did not apply", () => {
    const { model } = run(cancelling(), read("post-cancel", status("CONFIRMED")))
    expect(model.state).toEqual({ kind: "confirmed", notCancelled: true })
    expect(model.signal).toBeNull()
  })

  it.each<[RegistrationStatus, RegistrationState["kind"]]>([
    ["QUEUED", "processing"],
    ["PENDING", "processing"],
    ["REVIEW", "review"],
    ["WAITLISTED", "waitlisted"],
  ])("%s after the read shows what the backend says (%s)", (backend, expected) => {
    expect(kindOf(run(cancelling(), read("post-cancel", status(backend))).model)).toBe(expected)
  })

  it("a failed read after the DELETE is unknown, last known confirmed", () => {
    const { model } = run(cancelling(), read("post-cancel", failedRead()))
    expect(model.state).toMatchObject({
      kind: "unknown",
      origin: "cancel",
      lastKnown: "confirmed",
    })
  })

  it("a failed DELETE is unknown, last known confirmed, with one recovery read", () => {
    const { model, effects } = run(
      confirmed(),
      { type: "cancel-open" },
      { type: "cancel-confirm" },
      { type: "cancel-result", result: { kind: "failed", cause: "timeout", http: null, code: null } },
    )
    expect(model.state).toMatchObject({ kind: "unknown", origin: "cancel", lastKnown: "confirmed" })
    expect(effects).toContainEqual({ type: "schedule-recovery", delayMs: RECOVERY_DELAY_MS })
  })

  it("an uncertain cancel resolved by a later read says cancelled or not applied", () => {
    const unknown = run(cancelling(), read("post-cancel", failedRead())).model
    const done = run(unknown, { type: "retry" }, read("user", status("NOT_REGISTERED")))
    expect(kindOf(done.model)).toBe("not-registered")
    expect(done.model.signal?.kind).toBe("cancelled")

    const kept = run(unknown, { type: "retry" }, read("user", status("CONFIRMED")))
    expect(kept.model.state).toEqual({ kind: "confirmed", notCancelled: true })
  })

  it("404 from the cancel is event-not-found", () => {
    const { model } = run(
      confirmed(),
      { type: "cancel-open" },
      { type: "cancel-confirm" },
      { type: "cancel-result", result: { kind: "not-found" } },
    )
    expect(kindOf(model)).toBe("event-not-found")
  })
})

describe("sessions and visits", () => {
  it("a new visit starts from checking and stops any poll", () => {
    const { model, effects } = run(processing(), { type: "visit" })
    expect(kindOf(model)).toBe("checking")
    expect(effects).toContainEqual({ type: "stop-poll" })
    expect(effects).toContainEqual({ type: "read", origin: "first" })
  })

  it("never reaches confirmed without a response that says CONFIRMED", () => {
    const reachable: RegistrationModel[] = [
      joining(),
      processing(),
      run(processing(), read("poll-final", status("QUEUED"))).model,
      run(joining(), join(uncertain("timeout"))).model,
      afterFirstRead("unavailable"),
    ]
    for (const model of reachable) {
      expect(kindOf(model)).not.toBe("confirmed")
    }
  })
})

describe("FAILED with a reason (Stage 2)", () => {
  const failed = (reason: RegistrationFailureReason): ReadResult => ({
    kind: "registration-failed",
    reason,
  })

  it.each([
    ["FULL", { kind: "rejected", reason: "FULL" }],
    ["NOT_OPEN", { kind: "rejected", reason: "NOT_OPEN" }],
    ["CLOSED", { kind: "rejected", reason: "CLOSED" }],
    ["CANCELLED", { kind: "rejected", reason: "CANCELLED" }],
    ["EVENT_NOT_FOUND", { kind: "not-completed" }],
    ["PROCESSING_FAILED", { kind: "not-completed" }],
  ] as const)("a first read of FAILED(%s) is the matching state, and the id is recorded", (reason, expected) => {
    const { model, effects } = run(initialModel(), { type: "visit" }, read("first", failed(reason)))
    expect(model.state).toEqual(expected)
    expect(effects).toContainEqual({ type: "record-id" })
  })

  it("FAILED after polling a queued request is terminal: the poll stops and nothing is registered", () => {
    const { model, effects } = run(processing(), read("poll", failed("PROCESSING_FAILED")))
    expect(kindOf(model)).toBe("not-completed")
    expect(effects).toContainEqual({ type: "stop-poll" })
    expect(effects).not.toContainEqual({ type: "start-poll" })
  })

  it("FAILED(FULL) after polling is the full message, which may be tried again", () => {
    const { model } = run(processing(), read("poll", failed("FULL")))
    expect(model.state).toEqual({ kind: "rejected", reason: "FULL" })
    // Try again is a new join, allowed for FULL and NOT_OPEN only.
    expect(run(model, { type: "register" }).effects).toContainEqual({ type: "join" })
  })

  it("FAILED(CLOSED) and FAILED(CANCELLED) cannot be registered again", () => {
    for (const reason of ["CLOSED", "CANCELLED"] as const) {
      const { model } = run(processing(), read("poll-final", failed(reason)))
      expect(run(model, { type: "register" }).effects).toEqual([])
    }
  })

  it("a user-started read that finds FAILED ends the uncertainty", () => {
    const unknown = run(joining(), join(uncertain("service", 503))).model
    const retry = run(unknown, { type: "retry" })
    const done = run(retry.model, read("user", failed("NOT_OPEN")))
    expect(done.model.state).toEqual({ kind: "rejected", reason: "NOT_OPEN" })
    expect(done.model.working).toBe(false)
  })

  it("a recovery read that finds FAILED is the failure, not 'not registered'", () => {
    const unknown = run(joining(), join(uncertain("timeout"))).model
    const done = run(unknown, read("recovery", failed("PROCESSING_FAILED")))
    expect(kindOf(done.model)).toBe("not-completed")
  })
})

describe("503 outcomes (Stage 2)", () => {
  it.each(["UNKNOWN", "NOT_EXECUTED"] as const)(
    "a join 503 with outcome %s is uncertain: unknown, one recovery read, never a second join",
    (outcome) => {
      const result: JoinResult = {
        kind: "uncertain",
        cause: "service",
        http: 503,
        code: outcome === "UNKNOWN" ? "REDIS_ADMISSION_UNAVAILABLE" : "SEAT_COUNTER_NOT_READY",
        outcome,
      }
      const { model, effects } = run(joining(), join(result))
      expect(model.state).toMatchObject({ kind: "unknown", origin: "join", recovering: true })
      expect(effects).toContainEqual({ type: "schedule-recovery", delayMs: RECOVERY_DELAY_MS })
      expect(effects).not.toContainEqual({ type: "join" })
      // Register stays withheld until a status read succeeds.
      expect(run(model, { type: "register" }).effects).toEqual([])
    },
  )
})
