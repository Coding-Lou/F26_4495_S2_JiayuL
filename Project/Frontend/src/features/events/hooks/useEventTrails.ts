import { useQueries } from "@tanstack/react-query"
import { trailFailureKindOf } from "@/features/trails/api/trailDetail"
import { trailDetailQueryOptions } from "@/features/trails/hooks/useTrailDetail"
import { isTrailId } from "@/features/trails/trailId"
import type { TrailDetail } from "@/features/trails/types/trail"

/** What an event screen knows of one event's trail (spec sections 7.3, 8.2). */
export type EventTrail =
  | { status: "loading" }
  | { status: "ready"; trail: TrailDetail }
  /** `404`: the trail no longer exists (GE34). */
  | { status: "gone" }
  /** Any other failure: the line is left out; the event stays usable. */
  | { status: "failed" }

const LOADING: EventTrail = { status: "loading" }
const GONE: EventTrail = { status: "gone" }
const FAILED: EventTrail = { status: "failed" }

/**
 * Hydrates the trails of the events on screen: one cached query per distinct
 * trail id, with the key and policy of Trail Detail (so two events on one
 * trail make one request). The caller passes only the rows it displays.
 */
export function useEventTrails(
  trailIds: readonly (string | null)[],
): ReadonlyMap<string, EventTrail> {
  const ids: string[] = []
  for (const value of trailIds) {
    const id = value?.toLowerCase() ?? null
    if (id !== null && isTrailId(id) && !ids.includes(id)) {
      ids.push(id)
    }
  }

  return useQueries({
    queries: ids.map((id) => trailDetailQueryOptions(id)),
    combine: (results) => {
      const trails = new Map<string, EventTrail>()
      results.forEach((result, index) => {
        const id = ids[index]
        if (result.data !== undefined) {
          trails.set(id, { status: "ready", trail: result.data })
        } else if (result.isError) {
          trails.set(
            id,
            trailFailureKindOf(result.error) === "not-found" ? GONE : FAILED,
          )
        } else {
          trails.set(id, LOADING)
        }
      })
      return trails
    },
  })
}
