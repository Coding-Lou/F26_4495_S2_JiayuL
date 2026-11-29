import { useCallback, useEffect, useMemo, useState } from "react"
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
 * One registration read per stored event id, on mount and on Check all
 * again: at most three at a time, in list order, with no polling, aborted on
 * unmount (FEATURE-015 section 11.2). A row keeps its last answer while it is
 * read again. Every answer feeds the in-memory snapshot (section 4.6).
 */
export function useMyEventReads(subject: string | null, ids: readonly string[]) {
  const [run, setRun] = useState(0)
  const [results, setResults] = useState<Readonly<Record<string, Result>>>({})
  const idsKey = ids.join(",")

  useEffect(() => {
    if (subject === null || idsKey === "") {
      return
    }
    const queue = idsKey.split(",")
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
        } else if (result.kind === "not-found") {
          dropSnapshot(subject, id)
          forgetEventId(subject, id)
          read = { kind: "gone" }
        } else {
          read = { kind: "failed" }
        }
        setResults((current) => ({ ...current, [id]: { run, read } }))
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
