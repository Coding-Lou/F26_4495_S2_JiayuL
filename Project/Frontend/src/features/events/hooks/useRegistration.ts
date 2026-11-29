import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react"
import { getAuthenticatedSubject } from "@/features/auth"
import { initialModel, type RegistrationModel } from "../model/registrationMachine"
import { getRegistrationStore } from "../state/registrationStore"

const NO_SESSION_MODEL: RegistrationModel = initialModel()
const NO_UNSUBSCRIBE = () => undefined
const subscribeNothing = () => NO_UNSUBSCRIBE

export type RegistrationControls = {
  model: RegistrationModel
  register: () => void
  /** Check status, Check again, and Try again (after a failed first read). */
  recheck: () => void
  openCancel: () => void
  keepRegistration: () => void
  confirmCancel: () => void
}

/**
 * The registration of the signed-in user for one event, from the shared
 * state holder (FEATURE-015 D9). The panel needs only the event id (D5).
 * Without a subject nothing is requested.
 */
export function useRegistration(eventId: string): RegistrationControls {
  const subject = getAuthenticatedSubject()
  const store = useMemo(
    () => (subject !== null ? getRegistrationStore(subject, eventId) : null),
    [subject, eventId],
  )

  useEffect(() => store?.acquire(), [store])

  const model = useSyncExternalStore(
    store !== null ? store.subscribe : subscribeNothing,
    store !== null ? store.getSnapshot : () => NO_SESSION_MODEL,
  )

  const register = useCallback(() => store?.dispatch({ type: "register" }), [store])
  const recheck = useCallback(() => store?.dispatch({ type: "retry" }), [store])
  const openCancel = useCallback(() => store?.dispatch({ type: "cancel-open" }), [store])
  const keepRegistration = useCallback(
    () => store?.dispatch({ type: "cancel-keep" }),
    [store],
  )
  const confirmCancel = useCallback(
    () => store?.dispatch({ type: "cancel-confirm" }),
    [store],
  )

  return { model, register, recheck, openCancel, keepRegistration, confirmCancel }
}
