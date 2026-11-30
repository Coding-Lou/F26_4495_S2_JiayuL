import { vi } from "vitest"

/**
 * A stand-in for the `@/features/auth` module in tests: only the session
 * token provider and the few things the Events screens read. Business data is
 * never mocked here; this is the identity provider boundary.
 */
class NotAuthenticatedError extends Error {
  constructor() {
    super("No session")
    this.name = "NotAuthenticatedError"
  }
}

export const authControl = {
  subject: "subject-1" as string | null,
  token: "test-token",
  /** What `useAuth()` reports; the public Events pages read it. */
  status: "authenticated" as "authenticated" | "unauthenticated" | "initializing",
}

export const registeredCleanups: Array<() => void> = []

export const authModule = {
  NotAuthenticatedError,
  getAccessToken: vi.fn(async () => {
    if (authControl.subject === null) {
      throw new NotAuthenticatedError()
    }
    return authControl.token
  }),
  getAuthenticatedSubject: () => authControl.subject,
  registerSessionCleanup: (cleanup: () => void) => {
    registeredCleanups.push(cleanup)
    return () => undefined
  },
  useAuth: () => ({ status: authControl.status }),
  AccountControls: () => null,
}
