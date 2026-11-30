import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { readRegistrationStatus } from "../api/registration"
import { recordSnapshot, dropSnapshot } from "../state/snapshots"
import { forgetEventId } from "../storage/eventSession"
import type { RegistrationStatus } from "../types/events"

/** At most this many registration reads run at once (spec section 11.2). */
export const MY_EVENTS_CONCURRENCY = 3

/** What the backend said about one stored event. */
export type MyEventRead =
  | { kind: "pending" }
  | { kind: "status"; status: RegistrationStatus }
  | { kind: "failed" }
  /** `404`: removed from the list and from storage. */
  | { kind: "gone" }

type Result = { run: number; read: MyEventRead }


const PENDING: MyEventRead = { kind: "pending" }

/**
 * One registration read per given event id, on mount and on Check all again:
 * at most three at a time, in list order, with no polling, aborted on unmount
 * (FEATURE-015 section 11.2). The ids are the session ids that the persisted
 * list does not already show (Stage 2), at most 20. An id that has been read
 * in this run is not read again when the list of ids changes, so paging the
 * persisted list never repeats a request. A row keeps its last answer while
 * it is read again. Every answer feeds the in-memory snapshot (section 4.6).
 */
export function useMyEventReads(subject: string | null, ids: readonly string[]) {
  const [run, setRun] = useState(0)
  const [results, setResults] = useState<Readonly<Record<string, Result>>>({})
  const resultsRef = useRef(results)
  const idsKey = ids.join(",")

  useEffect(() => {
    resultsRef.current = results
  }, [results])

  useEffect(() => {
    if (subject === null || idsKey === "") {
      return
    }
    // Ids already answered in this run are not asked again.
    const queue = idsKey
      .split(",")
      .filter((id) => resultsRef.current[id]?.run !== run)
    const controller = new AbortController()

    const worker = async () => {
      for (;;) {
        const id = queue.shift()
        if (id === undefined || controller.signal.aborted) {
          return
        }
        const result = await readRegistrationStatus(id, controller.signal)
        if (controller.signal.aborted) {
          return
        }

        let read: MyEventRead
        if (result.kind === "status") {
          recordSnapshot(subject, id, result.status)
          read = { kind: "status", status: result.status }
        } else if (result.kind === "registration-failed") {
          // A permanent rejection: no registration is held.
          dropSnapshot(subject, id)
          read = { kind: "status", status: "NOT_REGISTERED" }
        } else if (result.kind === "not-found") {
          dropSnapshot(subject, id)
          forgetEventId(subject, id)
          read = { kind: "gone" }
        } else {
          read = { kind: "failed" }
        }
        const answered: Result = { run, read }
        resultsRef.current = { ...resultsRef.current, [id]: answered }
        setResults((current) => ({ ...current, [id]: answered }))
      }
    }

    const workers = Math.min(MY_EVENTS_CONCURRENCY, queue.length)
    for (let index = 0; index < workers; index += 1) {
      void worker()
    }
    return () => controller.abort()
  }, [subject, idsKey, run])

  const recheckAll = useCallback(() => setRun((current) => current + 1), [])

  const reads = useMemo(() => {
    const map = new Map<string, MyEventRead>()
    for (const id of ids) {
      map.set(id, results[id]?.read ?? PENDING)
    }
    return map
    // `ids` is represented by `idsKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey, results])

  const checking = ids.some((id) => (results[id]?.run ?? -1) < run)

  return { reads, checking, recheckAll }
}
