import { clearEventIds } from "../storage/eventSession"
import { clearSnapshots } from "./snapshots"

/**
 * The end of a session for Group Events (FEATURE-015 section 4.5). Kept
 * apart from the registration state holder so that the session boundary,
 * which is mounted for every route, does not pull the request layer, the
 * state machine, or the poller into the public entry: whatever has been
 * loaded registers itself here, and the rest is nothing to clean.
 */
const disposers = new Set<() => void>()

/** Registers what must stop when the session ends (loops, requests). */
export function onEventsSessionEnd(dispose: () => void): void {
  disposers.add(dispose)
}

/** Sign-out and expiry: no loop, snapshot, or stored list survives. */
export function endEventsSession(): void {
  for (const dispose of disposers) {
    dispose()
  }
  clearSnapshots()
  clearEventIds()
}
