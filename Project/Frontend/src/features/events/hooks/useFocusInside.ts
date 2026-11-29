import { useRef, type FocusEvent } from "react"

/**
 * Whether keyboard focus is inside a region, as far as the region can tell
 * when one of its controls is removed (FEATURE-015 section 9.5). A removed
 * focused control may fire no blur, so "inside" stays true then; a blur to
 * somewhere else, or to nothing while the control still exists, clears it.
 */
export function useFocusInside<T extends HTMLElement>() {
  const rootRef = useRef<T>(null)
  const inside = useRef(false)

  const onFocusCapture = () => {
    inside.current = true
  }

  const onBlurCapture = (event: FocusEvent<T>) => {
    const root = rootRef.current
    const leaving = event.target
    if (
      root === null ||
      (event.relatedTarget instanceof Node && root.contains(event.relatedTarget))
    ) {
      return
    }
    window.setTimeout(() => {
      if (leaving.isConnected && !root.contains(document.activeElement)) {
        inside.current = false
      }
    }, 0)
  }

  return { rootRef, inside, handlers: { onFocusCapture, onBlurCapture } }
}
