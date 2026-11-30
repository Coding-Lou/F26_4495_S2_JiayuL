import { vi } from "vitest"

/** One request as the fake network saw it. */
export type Call = {
  method: string
  /** Path and query, as sent to `fetch`. */
  url: string
  headers: Headers
  body: BodyInit | null | undefined
  signal: AbortSignal | null | undefined
}

export function jsonResponse(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
  })
}

/** A `ProblemDetail` with the backend's custom `code` (CD section 1). */
export function problemResponse(
  status: number,
  code: string,
  extra: Record<string, unknown> = {},
): Response {
  return new Response(
    JSON.stringify({ status, code, detail: "text that must never be shown", ...extra }),
    { status, headers: { "Content-Type": "application/problem+json" } },
  )
}

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

type Handler = (call: Call) => Response | Promise<Response>

/**
 * Replaces `fetch` with a recording fake. A request whose signal aborts
 * rejects with an `AbortError`, as the browser's does. Only `fetch` is faked:
 * the request layers under test are the real ones.
 */
export function installFetch(handler: Handler) {
  const calls: Call[] = []
  const fake = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const call: Call = {
      method: (init?.method ?? "GET").toUpperCase(),
      url: String(input),
      headers: new Headers(init?.headers),
      body: init?.body,
      signal: init?.signal,
    }
    calls.push(call)

    return new Promise<Response>((resolve, reject) => {
      const abort = () =>
        reject(new DOMException("The operation was aborted.", "AbortError"))
      if (call.signal?.aborted) {
        abort()
        return
      }
      call.signal?.addEventListener("abort", abort, { once: true })
      Promise.resolve(handler(call)).then(resolve, reject)
    })
  })
  vi.stubGlobal("fetch", fake)
  return { calls, fake }
}

/** The calls to the registration endpoints, by kind. */
export function registrationCalls(calls: readonly Call[]) {
  return {
    joins: calls.filter((c) => c.method === "POST"),
    reads: calls.filter((c) => c.method === "GET" && c.url.endsWith("/registrations/me")),
    cancels: calls.filter((c) => c.method === "DELETE"),
  }
}
