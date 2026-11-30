import { useCallback, useEffect, useRef, type RefObject } from "react"

type Options = {
  /** The ids of the rows on screen, in order. */
  ids: readonly string[]
  /** The next page is loading. */
  fetching: boolean
  hasMore: boolean
  /** The list whose rows carry `data-event-id`. */
  listRef: RefObject<HTMLElement | null>
  /** Where focus goes when the button went away and no row was added. */
  fallbackRef: RefObject<HTMLElement | null>
}

/**
 * Show more keeps its place while it works; when the page arrives, focus
 * moves to the first row that was added, so keyboard and screen reader users
 * land on the new content. Returns `mark`, called with the ids on screen when
 * Show more is pressed.
 */
export function useFocusAfterMore({
  ids,
  fetching,
  hasMore,
  listRef,
  fallbackRef,
}: Options): (current: readonly string[]) => void {
  const before = useRef<ReadonlySet<string> | null>(null)

  useEffect(() => {
    const previous = before.current
    if (previous === null || fetching) {
      return
    }
    before.current = null
    const fresh = ids.find((id) => !previous.has(id))
    const target =
      fresh !== undefined
        ? listRef.current?.querySelector<HTMLElement>(
            `[data-event-id="${fresh}"]`,
          )
        : null
    if (target) {
      target.focus()
    } else if (!hasMore) {
      fallbackRef.current?.focus({ preventScroll: true })
    }
  }, [fetching, hasMore, ids, listRef, fallbackRef])

  return useCallback((current: readonly string[]) => {
    before.current = new Set(current)
  }, [])
}
