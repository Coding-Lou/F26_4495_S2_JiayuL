import {
  cancelRegistration,
  joinRegistration,
  readRegistrationStatus,
  STATUS_READ_TIMEOUT_MS,
  type ReadResult,
} from "../api/registration"
import { normalizeEventId } from "../eventId"
import {
  initialModel,
  transition,
  type Action,
  type Effect,
  type ReadOrigin,
  type RegistrationModel,
} from "../model/registrationMachine"
import { forgetEventId, recordEventId } from "../storage/eventSession"
import { endEventsSession, onEventsSessionEnd } from "./eventsSession"
import { createPoller, type Poller } from "./poller"
import { dropSnapshot, recordSnapshot } from "./snapshots"

/**
 * The registration state holder (FEATURE-015 D9): one per (subject, event),
 * shared by every panel instance, so there is exactly one poll loop and one
 * join in flight per event. It runs the pure machine of
 * `model/registrationMachine.ts` and executes its effects; it holds no
 * rules of its own beyond lifetime:
 *
 * - reads and polling are tied to the panels that show the state and are
 *   aborted when the last one goes (navigation, sign-out);
 * - a join or cancel is never aborted (D11), so a visit that begins while one
 *   is in flight shows it as it settles instead of starting over.
 */
export type RegistrationStore = {
  getSnapshot: () => RegistrationModel
  subscribe: (listener: () => void) => () => void
  /** A panel is showing this state: starts the visit, returns its release. */
  acquire: () => () => void
  dispatch: (action: Action) => void
}

const stores = new Map<string, RegistrationStore & { dispose: () => void }>()

export function getRegistrationStore(
  subject: string,
  eventId: string,
): RegistrationStore {
  const id = normalizeEventId(eventId)
  const key = `${subject}/${id}`
  let store = stores.get(key)
  if (store === undefined) {
    store = createRegistrationStore(subject, id)
    stores.set(key, store)
  }
  return store
}

onEventsSessionEnd(() => {
  for (const store of stores.values()) {
    store.dispose()
  }
  stores.clear()
})

/** Sign-out and expiry: no loop, request, snapshot, or list survives. */
export function endRegistrationSessions(): void {
  endEventsSession()
}

function createRegistrationStore(subject: string, eventId: string) {
  let model = initialModel()
  const listeners = new Set<() => void>()
  let refs = 0
  let disposed = false
  /** Joins and cancels that have been sent and not yet answered. */
  let inFlight = 0
  let readController: AbortController | null = null
  let recoveryTimer: number | undefined

  const poller: Poller = createPoller({
    read: async (signal, final) => {
      const result = await readRegistrationStatus(
        eventId,
        signal,
        STATUS_READ_TIMEOUT_MS,
      )
      if (signal.aborted || disposed) {
        return false
      }
      remember(result)
      dispatch({
        type: "read-result",
        origin: final ? "poll-final" : "poll",
        result,
      })
      return model.state.kind === "processing"
    },
  })

  function remember(result: ReadResult) {
    if (result.kind === "status") {
      recordSnapshot(subject, eventId, result.status)
    } else if (result.kind === "not-found" || result.kind === "registration-failed") {
      // No registration is held: nothing for a list row to say.
      dropSnapshot(subject, eventId)
    }
  }

  function dispatch(action: Action) {
    if (disposed) {
      return
    }
    const next = transition(model, action)
    const changed = next.model !== model
    model = next.model
    if (changed) {
      for (const listener of [...listeners]) {
        listener()
      }
    }
    for (const effect of next.effects) {
      run(effect)
    }
  }

  function startRead(origin: Exclude<ReadOrigin, "poll" | "poll-final">) {
    readController?.abort()
    const controller = new AbortController()
    readController = controller
    void readRegistrationStatus(eventId, controller.signal).then((result) => {
      if (controller.signal.aborted || disposed) {
        return
      }
      remember(result)
      dispatch({ type: "read-result", origin, result })
    })
  }

  function run(effect: Effect) {
    switch (effect.type) {
      case "record-id":
        recordEventId(subject, eventId)
        return
      case "forget-id":
        forgetEventId(subject, eventId)
        return
      case "stop-poll":
        poller.stop()
        return
      case "read":
        if (refs > 0) {
          startRead(effect.origin)
        }
        return
      case "start-poll":
        if (refs > 0 && !poller.running) {
          poller.start()
        }
        return
      case "schedule-recovery":
        window.clearTimeout(recoveryTimer)
        if (refs > 0) {
          recoveryTimer = window.setTimeout(() => {
            recoveryTimer = undefined
            const state = model.state
            if (refs > 0 && state.kind === "unknown" && state.recovering) {
              startRead("recovery")
            }
          }, effect.delayMs)
        }
        return
      case "join":
        inFlight += 1
        void joinRegistration(eventId).then((result) => {
          inFlight -= 1
          // A late answer after sign-out must not put a status back in memory.
          if (!disposed) {
            if (result.kind === "queued") {
              recordSnapshot(subject, eventId, "QUEUED")
            } else if (result.kind === "state") {
              recordSnapshot(subject, eventId, result.status)
            }
          }
          dispatch({ type: "join-result", result })
        })
        return
      case "cancel":
        inFlight += 1
        void cancelRegistration(eventId).then((result) => {
          inFlight -= 1
          dispatch({ type: "cancel-result", result })
        })
        return
    }
  }

  function release() {
    refs -= 1
    if (refs > 0) {
      return
    }
    // The last panel is gone: nothing more is read, polled, or scheduled.
    readController?.abort()
    readController = null
    poller.stop()
    window.clearTimeout(recoveryTimer)
    recoveryTimer = undefined
  }

  return {
    getSnapshot: () => model,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    acquire() {
      refs += 1
      if (refs === 1 && inFlight === 0) {
        // Every visit begins with one status read (recovery, CD section 3).
        dispatch({ type: "visit" })
      }
      let released = false
      return () => {
        if (!released) {
          released = true
          release()
        }
      }
    },
    dispatch,
    dispose() {
      disposed = true
      readController?.abort()
      poller.stop()
      window.clearTimeout(recoveryTimer)
      listeners.clear()
    },
  }
}
