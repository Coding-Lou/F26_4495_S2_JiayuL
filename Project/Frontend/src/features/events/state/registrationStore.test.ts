import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { authControl } from "@/test/authMock"
import {
  deferred,
  installFetch,
  jsonResponse,
  registrationCalls,
} from "@/test/http"
import { EVENT_SESSION_KEY, readEventIds } from "../storage/eventSession"
import {
  endRegistrationSessions,
  getRegistrationStore,
} from "./registrationStore"
import { freshSnapshot } from "./snapshots"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const ID = "aaaaaaaa-1111-4111-8111-111111111111"
const status = (value: string) =>
  jsonResponse(200, { status: value, registration: null })

let hidden = false
function setHidden(next: boolean) {
  hidden = next
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  })
  document.dispatchEvent(new Event("visibilitychange"))
}

beforeEach(() => {
  authControl.subject = "subject-1"
  hidden = false
  setHidden(false)
  vi.useFakeTimers()
  vi.setSystemTime(0)
})

afterEach(() => {
  endRegistrationSessions()
  vi.useRealTimers()
})

/**
 * A store whose first read said NOT_REGISTERED and whose join got a 202, so
 * it is polling. Every later read is answered by `readAnswer`.
 */
async function processing(readAnswer: () => Response | Promise<Response>) {
  let first = true
  const { calls } = installFetch((call) => {
    if (call.method === "POST") {
      return jsonResponse(202, { status: "QUEUED", registration: null })
    }
    if (first) {
      first = false
      return status("NOT_REGISTERED")
    }
    return readAnswer()
  })
  const store = getRegistrationStore("subject-1", ID)
  const release = store.acquire()
  await vi.advanceTimersByTimeAsync(0)
  store.dispatch({ type: "register" })
  await vi.advanceTimersByTimeAsync(0)
  expect(store.getSnapshot().state.kind).toBe("processing")
  return { store, release, calls }
}

describe("the registration state holder", () => {
  it("is one store per subject and event", () => {
    expect(getRegistrationStore("subject-1", ID)).toBe(
      getRegistrationStore("subject-1", ID.toUpperCase()),
    )
    expect(getRegistrationStore("subject-1", ID)).not.toBe(
      getRegistrationStore("subject-2", ID),
    )
  })

  it("polls on the schedule, and a 60 s budget ends in processing-delayed with one final read", async () => {
    const { store, calls } = await processing(() => status("QUEUED"))

    await vi.advanceTimersByTimeAsync(1000)
    expect(registrationCalls(calls).reads).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(59_000)
    const reads = registrationCalls(calls).reads
    // The visit's first read, then one read per schedule step inside 60 s.
    expect(reads.length).toBeGreaterThan(10)
    expect(store.getSnapshot().state.kind).toBe("processing-delayed")

    // The run is over: nothing more is sent, and nothing says failed.
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    expect(registrationCalls(calls).reads).toHaveLength(reads.length)
    expect(store.getSnapshot().state.kind).toBe("processing-delayed")
  })

  it("Check again starts one new bounded run", async () => {
    let answer = "QUEUED"
    const { store, calls } = await processing(() => status(answer))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.getSnapshot().state.kind).toBe("processing-delayed")

    const before = registrationCalls(calls).reads.length
    store.dispatch({ type: "retry" })
    await vi.advanceTimersByTimeAsync(0)
    expect(registrationCalls(calls).reads.length).toBe(before + 1)
    expect(store.getSnapshot().state.kind).toBe("processing")

    answer = "CONFIRMED"
    await vi.advanceTimersByTimeAsync(1000)
    expect(store.getSnapshot().state.kind).toBe("confirmed")
    const total = registrationCalls(calls).reads.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(registrationCalls(calls).reads).toHaveLength(total)
  })

  it("pauses while hidden, without counting hidden time, and reads once on return", async () => {
    const { store, calls } = await processing(() => status("QUEUED"))
    await vi.advanceTimersByTimeAsync(1000)
    const reads = () => registrationCalls(calls).reads.length

    setHidden(true)
    const hiddenAt = reads()
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(reads()).toBe(hiddenAt)
    expect(store.getSnapshot().state.kind).toBe("processing")

    setHidden(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(reads()).toBe(hiddenAt + 1)
    expect(store.getSnapshot().state.kind).toBe("processing")
  })

  it("three consecutive failed polling reads end in unknown, never failure, and stop", async () => {
    const { store, calls } = await processing(
      () => new Response(null, { status: 503 }),
    )
    await vi.advanceTimersByTimeAsync(60_000)
    expect(store.getSnapshot().state).toMatchObject({
      kind: "unknown",
      origin: "poll",
      lastKnown: "processing",
    })
    const total = registrationCalls(calls).reads.length
    // First visit read + exactly three failed polls.
    expect(total).toBe(4)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(registrationCalls(calls).reads).toHaveLength(total)
  })

  it("aborts the read in flight and polls no more when the last panel goes", async () => {
    const hold = deferred<Response>()
    const { release, calls } = await processing(() => hold.promise)
    await vi.advanceTimersByTimeAsync(1000)
    const inFlight = registrationCalls(calls).reads.at(-1)
    expect(inFlight?.signal?.aborted).toBe(false)

    release()
    expect(inFlight?.signal?.aborted).toBe(true)
    const total = registrationCalls(calls).reads.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(registrationCalls(calls).reads).toHaveLength(total)
  })

  it("two panels share one loop, and it ends only with the last", async () => {
    const { release, calls, store } = await processing(() => status("QUEUED"))
    const second = store.acquire()
    await vi.advanceTimersByTimeAsync(0)
    const before = registrationCalls(calls).reads.length

    release()
    await vi.advanceTimersByTimeAsync(2600)
    // Still polling for the second panel: one loop, reads continue.
    expect(registrationCalls(calls).reads.length).toBeGreaterThan(before)

    second()
    const after = registrationCalls(calls).reads.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(registrationCalls(calls).reads).toHaveLength(after)
  })

  it("does not abort a join when its panel goes, and shows it on the next visit", async () => {
    const hold = deferred<Response>()
    const fetchState = installFetch((call) =>
      call.method === "POST" ? hold.promise : status("NOT_REGISTERED"),
    )
    const store = getRegistrationStore("subject-1", ID)
    const release = store.acquire()
    await vi.advanceTimersByTimeAsync(0)
    store.dispatch({ type: "register" })
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSnapshot().state.kind).toBe("joining")

    release()
    const join = registrationCalls(fetchState.calls).joins[0]
    expect(join.signal?.aborted).toBe(false)

    // A new visit while it is in flight does not start over or send another.
    const again = store.acquire()
    expect(store.getSnapshot().state.kind).toBe("joining")
    store.dispatch({ type: "register" })
    expect(registrationCalls(fetchState.calls).joins).toHaveLength(1)

    hold.resolve(jsonResponse(202, { status: "QUEUED", registration: null }))
    await vi.advanceTimersByTimeAsync(0)
    expect(store.getSnapshot().state.kind).toBe("processing")
    again()
  })

  it("an abandoned join that settles without a panel leaves nothing running", async () => {
    const hold = deferred<Response>()
    const fetchState = installFetch((call) =>
      call.method === "POST" ? hold.promise : status("NOT_REGISTERED"),
    )
    const store = getRegistrationStore("subject-1", ID)
    const release = store.acquire()
    await vi.advanceTimersByTimeAsync(0)
    store.dispatch({ type: "register" })
    await vi.advanceTimersByTimeAsync(0)
    release()

    hold.resolve(jsonResponse(202, { status: "QUEUED", registration: null }))
    const reads = registrationCalls(fetchState.calls).reads.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(registrationCalls(fetchState.calls).reads).toHaveLength(reads)
    // The next visit reads first; it does not trust a stale state.
    store.acquire()
    expect(store.getSnapshot().state.kind).toBe("checking")
  })

  it("sign-out ends loops, snapshots, the session list, and the stores", async () => {
    const { store, calls } = await processing(() => status("QUEUED"))
    await vi.advanceTimersByTimeAsync(1000)
    expect(freshSnapshot("subject-1", ID)).toBe("QUEUED")
    expect(readEventIds("subject-1")).toEqual([ID])

    endRegistrationSessions()
    const total = registrationCalls(calls).reads.length
    await vi.advanceTimersByTimeAsync(120_000)
    expect(registrationCalls(calls).reads).toHaveLength(total)
    expect(freshSnapshot("subject-1", ID)).toBeNull()
    expect(window.sessionStorage.getItem(EVENT_SESSION_KEY)).toBeNull()
    expect(getRegistrationStore("subject-1", ID)).not.toBe(store)
  })

  it("keeps a snapshot of every authoritative answer, in memory only", async () => {
    installFetch(() => status("CONFIRMED"))
    const store = getRegistrationStore("subject-1", ID)
    store.acquire()
    await vi.advanceTimersByTimeAsync(0)
    expect(freshSnapshot("subject-1", ID)).toBe("CONFIRMED")
    expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("CONFIRMED")
  })
})
