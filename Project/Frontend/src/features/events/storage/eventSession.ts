import { isEventId, normalizeEventId } from "../eventId"

/**
 * The session list behind production My events (FEATURE-015 section 4.5, D8):
 * the ids of events this user opened or joined in this tab, most recently
 * touched first.
 *
 * One `sessionStorage` key, defined only here, holding `{ v, owner, ids }`
 * and nothing else: no status, no title, no token. Never `localStorage`. It is
 * bound to the signed-in subject exactly like the planner session and the
 * loadout: read only for a known owner, discarded whole on a bad shape or
 * another owner, never written without an owner, and removed when the session
 * ends.
 */
export const EVENT_SESSION_KEY = "outdoor-trip-companion.events"

const EVENT_SESSION_VERSION = 1

/** At most this many ids are kept; the least recently touched go first. */
export const MAX_SESSION_EVENTS = 20

type StoredEvents = {
  v: typeof EVENT_SESSION_VERSION
  owner: string
  ids: string[]
}

/** The ids stored for `owner`. Anything untrustworthy is removed. */
export function readEventIds(owner: string | null): string[] {
  if (owner === null || owner === "") {
    return []
  }

  let raw: string | null
  try {
    raw = window.sessionStorage.getItem(EVENT_SESSION_KEY)
  } catch {
    return []
  }
  if (raw === null) {
    return []
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    clearEventIds()
    return []
  }

  const ids = readValue(parsed, owner)
  if (ids === null) {
    clearEventIds()
    return []
  }
  return ids
}

function readValue(value: unknown, owner: string): string[] | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  // Someone else's, or no one's: not restored, in whole or in part.
  if (
    record.v !== EVENT_SESSION_VERSION ||
    typeof record.owner !== "string" ||
    record.owner !== owner ||
    !Array.isArray(record.ids)
  ) {
    return null
  }

  const ids: string[] = []
  for (const entry of record.ids) {
    if (!isEventId(entry)) {
      return null
    }
    const id = normalizeEventId(entry)
    if (!ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids.slice(0, MAX_SESSION_EVENTS)
}

function write(owner: string, ids: readonly string[]): void {
  if (ids.length === 0) {
    clearEventIds()
    return
  }
  const stored: StoredEvents = {
    v: EVENT_SESSION_VERSION,
    owner,
    ids: ids.slice(0, MAX_SESSION_EVENTS),
  }
  try {
    window.sessionStorage.setItem(EVENT_SESSION_KEY, JSON.stringify(stored))
  } catch {
    // Without storage the list simply is not kept.
  }
}

/** Moves `id` to the front, or adds it there. No owner, no write. */
export function recordEventId(owner: string | null, id: string): void {
  if (owner === null || owner === "" || !isEventId(id)) {
    return
  }
  const wanted = normalizeEventId(id)
  const ids = readEventIds(owner).filter((stored) => stored !== wanted)
  write(owner, [wanted, ...ids])
}

/** Removes `id`, as a `404` from any read requires. */
export function forgetEventId(owner: string | null, id: string): void {
  if (owner === null || owner === "" || !isEventId(id)) {
    return
  }
  const wanted = normalizeEventId(id)
  const ids = readEventIds(owner)
  if (ids.includes(wanted)) {
    write(owner, ids.filter((stored) => stored !== wanted))
  }
}

export function clearEventIds(): void {
  try {
    window.sessionStorage.removeItem(EVENT_SESSION_KEY)
  } catch {
    // Nothing was stored that could be read back.
  }
}
