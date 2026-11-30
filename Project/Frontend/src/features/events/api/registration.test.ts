import { beforeEach, describe, expect, it, vi } from "vitest"
import { authControl, authModule } from "@/test/authMock"
import {
  installFetch,
  jsonResponse,
  problemResponse,
} from "@/test/http"
import {
  cancelRegistration,
  joinRegistration,
  readRegistrationStatus,
} from "./registration"

vi.mock("@/features/auth", async () => (await import("@/test/authMock")).authModule)

const ID = "AAAAAAAA-1111-4111-8111-111111111111"
const PATH = "/api/group-events/aaaaaaaa-1111-4111-8111-111111111111/registrations"

beforeEach(() => {
  authControl.subject = "subject-1"
  authControl.token = "test-token"
  vi.clearAllMocks()
})

describe("the request layer", () => {
  it("sends the bearer token and the event id in the path, with no body, on join", async () => {
    const { calls } = installFetch(() => jsonResponse(202, { status: "QUEUED", registration: null }))
    await joinRegistration(ID)

    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe("POST")
    expect(calls[0].url).toBe(PATH)
    expect(calls[0].headers.get("Authorization")).toBe("Bearer test-token")
    expect(calls[0].body).toBeUndefined()
    expect(calls[0].headers.has("Content-Type")).toBe(false)
  })

  it("never sends the owner in a body, path, or query", async () => {
    const { calls } = installFetch(() => jsonResponse(200, { status: "NOT_REGISTERED", registration: null }))
    await readRegistrationStatus(ID)
    await joinRegistration(ID)
    await cancelRegistration(ID)
    for (const call of calls) {
      expect(call.url).not.toContain("subject-1")
      expect(call.url).not.toContain("?")
      expect(call.body).toBeUndefined()
    }
  })

  it("obtains the token right before each request", async () => {
    installFetch(() => jsonResponse(200, { status: "NOT_REGISTERED", registration: null }))
    await readRegistrationStatus(ID)
    authControl.token = "renewed-token"
    const { calls } = installFetch(() => jsonResponse(200, { status: "NOT_REGISTERED", registration: null }))
    await readRegistrationStatus(ID)
    expect(calls[0].headers.get("Authorization")).toBe("Bearer renewed-token")
    expect(authModule.getAccessToken).toHaveBeenCalledTimes(2)
  })

  it("reads status with GET .../registrations/me", async () => {
    const { calls } = installFetch(() => jsonResponse(200, { status: "CONFIRMED", registration: { id: "x" } }))
    const result = await readRegistrationStatus(ID)
    expect(result).toEqual({ kind: "status", status: "CONFIRMED" })
    expect(calls[0].method).toBe("GET")
    expect(calls[0].url).toBe(`${PATH}/me`)
  })

  it("cancels with DELETE on the collection path", async () => {
    const { calls } = installFetch(() => new Response(null, { status: 204 }))
    expect(await cancelRegistration(ID)).toEqual({ kind: "sent" })
    expect(calls[0].method).toBe("DELETE")
    expect(calls[0].url).toBe(PATH)
  })

  it("never calls the create endpoint", async () => {
    const { calls } = installFetch(() => jsonResponse(200, { status: "NOT_REGISTERED" }))
    await readRegistrationStatus(ID)
    await joinRegistration(ID)
    await cancelRegistration(ID)
    expect(
      calls.some((call) => call.method === "POST" && call.url === "/api/group-events"),
    ).toBe(false)
  })

  it("makes no request without a session", async () => {
    authControl.subject = null
    const { calls } = installFetch(() => jsonResponse(200, {}))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "no-session" })
    expect(await readRegistrationStatus(ID)).toMatchObject({ kind: "failed", cause: "no-session" })
    expect(calls).toHaveLength(0)
  })
})

describe("join results", () => {
  it("202 is queued, whatever the body", async () => {
    installFetch(() => jsonResponse(202, { status: "QUEUED", registration: null }))
    expect(await joinRegistration(ID)).toEqual({ kind: "queued" })
    installFetch(() => new Response(null, { status: 202 }))
    expect(await joinRegistration(ID)).toEqual({ kind: "queued" })
  })

  it.each(["CONFIRMED", "PENDING", "QUEUED", "REVIEW", "WAITLISTED", "NOT_REGISTERED"] as const)(
    "200 carries the body's status %s",
    async (status) => {
      installFetch(() => jsonResponse(200, { status, registration: null }))
      expect(await joinRegistration(ID)).toEqual({ kind: "state", status })
    },
  )

  it("200 with a body that is not a status is uncertain, never a state", async () => {
    installFetch(() => jsonResponse(200, { status: "SOMETHING_NEW" }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "unexpected" })
    installFetch(() => new Response("not json", { status: 200 }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "unexpected" })
  })

  it.each(["FULL", "NOT_OPEN", "CLOSED", "CANCELLED"] as const)(
    "409 %s is a refusal with that reason",
    async (code) => {
      installFetch(() => problemResponse(409, code))
      expect(await joinRegistration(ID)).toEqual({ kind: "refused", reason: code })
    },
  )

  it("409 with a code it does not know is uncertain, and keeps the code", async () => {
    installFetch(() => problemResponse(409, "SOMETHING_ELSE"))
    expect(await joinRegistration(ID)).toEqual({
      kind: "uncertain",
      cause: "unexpected",
      http: 409,
      code: "SOMETHING_ELSE",
    })
  })

  it("404 EVENT_NOT_FOUND is not-found; a bare 404 is not", async () => {
    installFetch(() => problemResponse(404, "EVENT_NOT_FOUND"))
    expect(await joinRegistration(ID)).toEqual({ kind: "not-found" })
    installFetch(() => new Response(null, { status: 404 }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain" })
  })

  it.each(["SEAT_COUNTER_NOT_READY", "REDIS_ADMISSION_UNAVAILABLE"])(
    "503 %s is uncertain, with the code preserved",
    async (code) => {
      installFetch(() => problemResponse(503, code))
      expect(await joinRegistration(ID)).toEqual({
        kind: "uncertain",
        cause: "service",
        http: 503,
        code,
      })
    },
  )

  it("a network error is uncertain", async () => {
    installFetch(() => {
      throw new TypeError("Failed to fetch")
    })
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "network" })
  })

  it("a timeout is uncertain, and is not a network error", async () => {
    vi.useFakeTimers()
    try {
      installFetch(() => new Promise<Response>(() => undefined))
      const pending = joinRegistration(ID)
      await vi.advanceTimersByTimeAsync(20_000)
      expect(await pending).toMatchObject({ kind: "uncertain", cause: "timeout" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("401 is left to the session layer", async () => {
    installFetch(() => new Response(null, { status: 401 }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "no-session" })
  })

  it("parses a ProblemDetail without ever surfacing its text", async () => {
    installFetch(() => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"))
    const result = await joinRegistration(ID)
    expect(JSON.stringify(result)).not.toContain("never be shown")
  })

  it("a malformed ProblemDetail still gives an uncertain result", async () => {
    installFetch(() => new Response("<html>bad gateway</html>", { status: 502 }))
    expect(await joinRegistration(ID)).toEqual({
      kind: "uncertain",
      cause: "service",
      http: 502,
      code: null,
    })
  })
})

describe("status and cancel results", () => {
  it("a status read with 404 EVENT_NOT_FOUND is not-found", async () => {
    installFetch(() => problemResponse(404, "EVENT_NOT_FOUND"))
    expect(await readRegistrationStatus(ID)).toEqual({ kind: "not-found" })
  })

  it("a status read with 503 REDIS_ADMISSION_UNAVAILABLE failed, code kept", async () => {
    installFetch(() => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"))
    expect(await readRegistrationStatus(ID)).toMatchObject({
      kind: "failed",
      cause: "service",
      code: "REDIS_ADMISSION_UNAVAILABLE",
    })
  })

  it("a status read with an unreadable body failed", async () => {
    installFetch(() => jsonResponse(200, { nope: true }))
    expect(await readRegistrationStatus(ID)).toMatchObject({ kind: "failed", cause: "unexpected" })
  })

  it("a status read can be abandoned, and has a 10 s limit when asked", async () => {
    const controller = new AbortController()
    const { calls } = installFetch(() => new Promise<Response>(() => undefined))
    const pending = readRegistrationStatus(ID, controller.signal, 10_000)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    controller.abort()
    expect(await pending).toMatchObject({ kind: "failed", cause: "network" })

    vi.useFakeTimers()
    try {
      installFetch(() => new Promise<Response>(() => undefined))
      const timed = readRegistrationStatus(ID, undefined, 10_000)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await timed).toMatchObject({ kind: "failed", cause: "timeout" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("cancel: 404 EVENT_NOT_FOUND is not-found; a 503 failed", async () => {
    installFetch(() => problemResponse(404, "EVENT_NOT_FOUND"))
    expect(await cancelRegistration(ID)).toEqual({ kind: "not-found" })
    installFetch(() => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"))
    expect(await cancelRegistration(ID)).toMatchObject({ kind: "failed", cause: "service" })
  })
})

describe("FAILED status reads (Stage 2)", () => {
  it.each(["CANCELLED", "NOT_OPEN", "CLOSED", "FULL", "EVENT_NOT_FOUND", "PROCESSING_FAILED"] as const)(
    "reads FAILED with reason %s",
    async (reason) => {
      installFetch(() => jsonResponse(200, { status: "FAILED", registration: null, reason }))
      expect(await readRegistrationStatus(ID)).toEqual({ kind: "registration-failed", reason })
    },
  )

  it("a reason this client does not know is the neutral PROCESSING_FAILED", async () => {
    installFetch(() => jsonResponse(200, { status: "FAILED", registration: null, reason: "SOMETHING_NEW" }))
    expect(await readRegistrationStatus(ID)).toEqual({
      kind: "registration-failed",
      reason: "PROCESSING_FAILED",
    })
    installFetch(() => jsonResponse(200, { status: "FAILED", registration: null }))
    expect(await readRegistrationStatus(ID)).toEqual({
      kind: "registration-failed",
      reason: "PROCESSING_FAILED",
    })
  })

  it("FAILED is not a join answer: a join that says FAILED is uncertain", async () => {
    installFetch(() => jsonResponse(200, { status: "FAILED", registration: null, reason: "FULL" }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "unexpected" })
  })
})

describe("503 outcomes (Stage 2)", () => {
  it.each([
    ["REDIS_ADMISSION_UNAVAILABLE", "UNKNOWN"],
    ["SEAT_COUNTER_NOT_READY", "NOT_EXECUTED"],
  ] as const)("a join 503 %s carries its outcome %s, and is uncertain either way", async (code, outcome) => {
    installFetch(() => problemResponse(503, code, { outcome }))
    expect(await joinRegistration(ID)).toEqual({
      kind: "uncertain",
      cause: "service",
      http: 503,
      code,
      outcome,
    })
  })

  it("a 503 without an outcome, or with one this client does not know, is still uncertain", async () => {
    installFetch(() => problemResponse(503, "REDIS_ADMISSION_UNAVAILABLE"))
    expect(await joinRegistration(ID)).toEqual({
      kind: "uncertain",
      cause: "service",
      http: 503,
      code: "REDIS_ADMISSION_UNAVAILABLE",
    })
    installFetch(() => problemResponse(503, "X", { outcome: "MAYBE" }))
    expect(await joinRegistration(ID)).toMatchObject({ kind: "uncertain", cause: "service" })
  })
})
