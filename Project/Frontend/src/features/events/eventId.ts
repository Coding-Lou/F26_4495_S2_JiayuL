const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Whether a route segment can be an event id. Event ids are UUIDs; anything
 * else, `mine` included, is "event not found" with no request (spec
 * sections 3.1, 8.7).
 */
export function isEventId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value)
}

/** The form every key, request, and stored id uses. */
export function normalizeEventId(id: string): string {
  return id.toLowerCase()
}

/** GE29: the first 8 characters, upper-case. Never the whole id. */
export function eventReference(id: string): string {
  return id.slice(0, 8).toUpperCase()
}
