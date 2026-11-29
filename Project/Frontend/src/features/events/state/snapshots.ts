import type { RegistrationStatus } from "../types/events"

/**
 * The last authoritative registration status per (subject, event), kept in
 * memory only (FEATURE-015 section 4.6). Event-list rows use a fresh one and
 * never request anything themselves (D13). Never persisted; emptied when the
 * session ends.
 */
export const SNAPSHOT_FRESH_MS = 5 * 60 * 1000

type Snapshot = { status: RegistrationStatus; at: number }

const snapshots = new Map<string, Snapshot>()

function keyOf(subject: string, eventId: string): string {
  return `${subject}/${eventId.toLowerCase()}`
}

export function recordSnapshot(
  subject: string,
  eventId: string,
  status: RegistrationStatus,
  at: number = Date.now(),
): void {
  snapshots.set(keyOf(subject, eventId), { status, at })
}

export function dropSnapshot(subject: string, eventId: string): void {
  snapshots.delete(keyOf(subject, eventId))
}

/** The status read at most `SNAPSHOT_FRESH_MS` ago, else null (unknown). */
export function freshSnapshot(
  subject: string | null,
  eventId: string,
  now: number = Date.now(),
): RegistrationStatus | null {
  if (subject === null) {
    return null
  }
  const snapshot = snapshots.get(keyOf(subject, eventId))
  return snapshot !== undefined && now - snapshot.at <= SNAPSHOT_FRESH_MS
    ? snapshot.status
    : null
}

export function clearSnapshots(): void {
  snapshots.clear()
}
