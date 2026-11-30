import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react"
import {
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock,
  Hourglass,
  LoaderCircle,
} from "lucide-react"
import { Link } from "react-router-dom"
import { eventsContent } from "../eventsContent"
import { useFocusInside } from "../hooks/useFocusInside"
import type { RegistrationControls } from "../hooks/useRegistration"
import {
  announcementOf,
  signalText,
  stateText,
  type LineIcon,
} from "../model/registrationView"
import type { EventStatus } from "../types/events"

const content = eventsContent
const panel = content.panel

/** Placeholders appear only after this long (spec section 9.2). */
const CHECKING_DELAY_MS = 500

/**
 * The live region is emptied this long after it was written, so a stale line
 * is never left for a later reader. Emptying announces nothing.
 */
const LIVE_CLEAR_MS = 6000

type RegistrationPanelProps = {
  registration: RegistrationControls
  /** From the adapter's facts, when it has them. */
  eventStatus: EventStatus | null
  /** The facts show every listed seat taken (GE44). Never disables Register. */
  seatsFull: boolean
}

function LineIconView({ icon }: { icon: LineIcon }) {
  switch (icon) {
    case "spinner":
      return (
        <LoaderCircle
          aria-hidden="true"
          strokeWidth={2}
          className="events-icon events-spin"
        />
      )
    case "clock":
      return <Clock aria-hidden="true" strokeWidth={2} className="events-icon" />
    case "check":
      return (
        <CircleCheck
          aria-hidden="true"
          strokeWidth={2}
          className="events-icon"
          data-tone="success"
        />
      )
    case "hourglass":
      return (
        <Hourglass aria-hidden="true" strokeWidth={2} className="events-icon" />
      )
    case "none":
      return null
  }
}

/**
 * The registration panel (FEATURE-015 sections 8.4, 9): every state of the
 * user's registration for one event, derived by the shared state holder from
 * the last authoritative backend response. It needs only the event id (D5):
 * the facts it is given only choose between Register and a neutral line, and
 * seats, "full", and time never remove Register by themselves (D12).
 *
 * Focus: mount and automatic changes never move it. A control that has focus
 * is never removed without focus moving to the status line, and then the
 * live region stays silent for that change (section 9.5).
 */
export function RegistrationPanel({
  registration,
  eventStatus,
  seatsFull,
}: RegistrationPanelProps) {
  const { model, register, recheck, openCancel, keepRegistration, confirmCancel } =
    registration
  const { state, working, signal } = model

  const { rootRef: panelRef, inside: focusInside, handlers } =
    useFocusInside<HTMLElement>()
  const anchorRef = useRef<HTMLParagraphElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const registerRef = useRef<HTMLButtonElement>(null)
  const liveRef = useRef<HTMLSpanElement>(null)
  const liveTimer = useRef<number | undefined>(undefined)
  const pendingFocus = useRef<"keep" | "cancel" | null>(null)
  const previousKind = useRef(state.kind)
  const previousRecovering = useRef(false)
  const spokeChecking = useRef(false)
  const lastWritten = useRef("")
  const lastSignal = useRef(signal?.seq ?? 0)
  const mounted = useRef(false)

  const speak = useCallback((text: string, repeat: boolean) => {
    const node = liveRef.current
    if (node === null || (!repeat && text === lastWritten.current)) {
      return
    }
    lastWritten.current = text
    window.clearTimeout(liveTimer.current)
    node.textContent = ""
    liveTimer.current = window.setTimeout(() => {
      node.textContent = text
      liveTimer.current = window.setTimeout(() => {
        node.textContent = ""
      }, LIVE_CLEAR_MS)
    }, 50)
  }, [])

  /** A silent change replaced the last line: empty the region, announce nothing. */
  const silence = useCallback(() => {
    window.clearTimeout(liveTimer.current)
    lastWritten.current = ""
    if (liveRef.current !== null) {
      liveRef.current.textContent = ""
    }
  }, [])

  // Placeholders and the hidden "Checking" line wait 500 ms (section 9.2).
  const [showChecking, setShowChecking] = useState(false)
  // The visible "Your registration was cancelled." line: shown after a cancel
  // settles, gone as soon as the state moves on.
  const [cancelNote, setCancelNote] = useState(false)
  const cancelSeq = signal?.kind === "cancelled" ? signal.seq : 0
  const [surfacedSeq, setSurfacedSeq] = useState(cancelSeq)
  // Adjusted while rendering (not in an effect): a new cancel result shows the
  // line once; leaving "not registered" removes it. A remount shows nothing.
  if (cancelSeq !== surfacedSeq) {
    setSurfacedSeq(cancelSeq)
    setCancelNote(cancelSeq !== 0)
  } else if (cancelNote && state.kind !== "not-registered") {
    setCancelNote(false)
  }
  const checking = state.kind === "checking"
  useEffect(() => {
    if (!checking) {
      return
    }
    const timer = window.setTimeout(() => {
      setShowChecking(true)
      spokeChecking.current = true
      speak(panel.checking, false)
    }, CHECKING_DELAY_MS)
    return () => {
      window.clearTimeout(timer)
      setShowChecking(false)
    }
  }, [checking, speak])

  // Focus and announcements for each change of state (sections 9.5, 9.6).
  const kind = state.kind
  const signalSeq = signal?.seq ?? 0
  useEffect(() => {
    const before = previousKind.current
    previousKind.current = kind
    const recoveringNow = state.kind === "unknown" && state.recovering
    const wasRecovering = previousRecovering.current
    previousRecovering.current = recoveringNow
    const hadSignal = lastSignal.current
    lastSignal.current = signalSeq

    // The first run sees the mount state, which is not a change.
    if (!mounted.current) {
      mounted.current = true
      return
    }

    const cancelledNow =
      signal !== null && signal.kind === "cancelled" && signalSeq !== hadSignal
    const root = panelRef.current
    let moved = false
    if (root !== null) {
      if (pendingFocus.current !== null) {
        const target =
          pendingFocus.current === "keep" ? keepRef.current : cancelRef.current
        pendingFocus.current = null
        if (target !== null) {
          target.focus()
          moved = true
        }
      } else if (
        before === "cancelling" &&
        state.kind === "confirmed" &&
        focusInside.current &&
        !root.contains(document.activeElement)
      ) {
        // The cancel did not apply: back to step one, focused (section 9.4).
        cancelRef.current?.focus({ preventScroll: true })
        moved = true
      } else if (
        before !== kind &&
        focusInside.current &&
        !root.contains(document.activeElement)
      ) {
        if (kind === "joining" && registerRef.current !== null) {
          // Try again became the Registering button: focus follows it, and
          // the live region still says what was sent.
          registerRef.current.focus({ preventScroll: true })
        } else {
          anchorRef.current?.focus({ preventScroll: true })
          moved = true
        }
      }
    }

    // Announce XOR move: the focus move reads the new line itself. The one
    // exception is the cancel result: the line a focus move reads only says
    // "You're not registered", so the cancel message is still spoken.
    if (moved && !cancelledNow) {
      silence()
      return
    }
    if (signalSeq !== hadSignal && signal !== null) {
      speak(signalText(signal), true)
      return
    }
    // Same state, but a recovery that has just settled into "unknown" is news:
    // "Checking your status…" was spoken, so the result must be too.
    const settled = kind === "unknown" && wasRecovering && !recoveringNow
    if (before === kind && !settled) {
      return
    }
    if (kind === "joining") {
      speak(panel.sending, false)
      return
    }
    if (before === "checking" && !spokeChecking.current) {
      // Resolved within 500 ms: nothing is written.
      silence()
      return
    }
    spokeChecking.current = false
    const text = announcementOf(state)
    if (text !== null) {
      speak(text, false)
    } else {
      silence()
    }
  }, [kind, signalSeq, signal, state, speak, silence, panelRef, focusInside])

  useEffect(() => () => window.clearTimeout(liveTimer.current), [])

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && state.kind === "cancelling-confirm") {
      event.preventDefault()
      pendingFocus.current = "cancel"
      keepRegistration()
    }
  }

  const text = stateText(state)
  const busy =
    state.kind === "checking" ||
    state.kind === "joining" ||
    state.kind === "cancelling" ||
    working ||
    (state.kind === "unknown" && state.recovering)

  const closedByEvent =
    eventStatus === "CANCELLED" || eventStatus === "COMPLETED"

  const checkWord = working ? panel.checkingShort : null

  function renderBody() {
    if (state.kind === "checking") {
      return showChecking ? (
        <div aria-hidden="true">
          <span className="events-bar events-bar-line" />
          <span className="events-bar events-bar-sub" />
          <span className="sr-only">{panel.checking}</span>
        </div>
      ) : null
    }

    if (state.kind === "not-registered" && closedByEvent) {
      return (
        <>
          <p ref={anchorRef} tabIndex={-1} className="events-line">
            {eventStatus === "CANCELLED"
              ? content.wasCancelled
              : content.hasEnded}
          </p>
          <div className="events-actions">
            <Link to="/events" className="trip-control trip-button events-secondary">
              {content.findOther}
            </Link>
          </div>
        </>
      )
    }

    if (text === null) {
      return null
    }

    return (
      <>
        <p ref={anchorRef} tabIndex={-1} className="events-line">
          <LineIconView icon={text.icon} />
          <span>{text.line}</span>
        </p>
        {text.subs.map((sub, index) => (
          <p key={index} className="events-sub">
            {sub}
          </p>
        ))}
        {cancelNote && state.kind === "not-registered" ? (
          <p className="events-sub">{panel.cancelled}</p>
        ) : null}
        {renderControls()}
      </>
    )
  }

  /** One shape for every Register state, so the button keeps its place. */
  function registerControls(
    working: boolean,
    label?: string,
    note?: ReactNode,
  ) {
    return (
      <>
        <div className="events-actions">
          <RegisterButton
            buttonRef={registerRef}
            working={working}
            label={label}
            onActivate={register}
          />
        </div>
        {note ?? null}
      </>
    )
  }

  function renderControls() {
    switch (state.kind) {
      case "not-registered":
        return registerControls(
          false,
          undefined,
          seatsFull ? <p className="events-sub">{panel.allTaken}</p> : null,
        )

      case "joining":
        return registerControls(true)

      case "processing-delayed":
        return (
          <div className="events-actions">
            <SecondaryButton
              working={working}
              label={panel.checkAgain}
              workingLabel={checkWord ?? panel.checkingShort}
              onActivate={recheck}
            />
          </div>
        )

      case "review":
      case "waitlisted":
        return (
          <div className="events-actions">
            <SecondaryButton
              working={working}
              label={panel.checkStatus}
              workingLabel={panel.checkingShort}
              onActivate={recheck}
            />
          </div>
        )

      case "confirmed":
        return (
          <>
            {state.notCancelled ? (
              <p role="alert" className="events-not-cancelled">
                <CircleAlert aria-hidden="true" strokeWidth={2} className="events-icon" data-tone="danger" />
                <span>{panel.notCancelled}</span>
              </p>
            ) : null}
            <div className="events-actions">
              <button
                ref={cancelRef}
                type="button"
                className="trip-control events-quiet"
                onClick={() => {
                  pendingFocus.current = "keep"
                  openCancel()
                }}
              >
                <CircleX aria-hidden="true" strokeWidth={2} data-tone="danger" />
                {panel.cancel}
              </button>
            </div>
          </>
        )

      case "cancelling-confirm":
      case "cancelling": {
        const cancelling = state.kind === "cancelling"
        return (
          <div className="events-actions events-confirm">
            <button
              ref={keepRef}
              type="button"
              className="trip-control trip-button events-secondary"
              aria-disabled={cancelling ? true : undefined}
              onClick={() => {
                if (!cancelling) {
                  pendingFocus.current = "cancel"
                  keepRegistration()
                }
              }}
            >
              {panel.keep}
            </button>
            <button
              type="button"
              className="trip-control events-danger"
              aria-disabled={cancelling ? true : undefined}
              onClick={() => {
                if (!cancelling) {
                  confirmCancel()
                }
              }}
            >
              {cancelling ? (
                <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
              ) : null}
              {cancelling ? panel.cancelling : panel.cancel}
            </button>
          </div>
        )
      }

      case "rejected":
        return (
          <div className="events-actions">
            {state.reason === "FULL" || state.reason === "NOT_OPEN" ? (
              <SecondaryButton
                working={false}
                label={panel.tryAgain}
                workingLabel={panel.tryAgain}
                onActivate={register}
              />
            ) : null}
            <Link to="/events" className="events-link">
              {content.findOther}
            </Link>
          </div>
        )

      case "not-completed":
        return registerControls(false, panel.tryAgain)

      case "unknown":
        return state.recovering ? null : (
          <div className="events-actions">
            <button
              type="button"
              className="trip-control events-primary"
              aria-disabled={working ? true : undefined}
              onClick={() => {
                if (!working) {
                  recheck()
                }
              }}
            >
              {working ? (
                <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
              ) : null}
              {working ? panel.checkingShort : panel.checkStatus}
            </button>
          </div>
        )

      case "status-unavailable":
        return (
          <div className="events-actions">
            <SecondaryButton
              working={working}
              label={panel.tryAgain}
              workingLabel={content.failed.working}
              onActivate={recheck}
            />
          </div>
        )

      default:
        return null
    }
  }

  return (
    <section
      ref={panelRef}
      className="events-panel"
      aria-labelledby="events-panel-heading"
      {...handlers}
      onKeyDown={handleKeyDown}
    >
      <h2 id="events-panel-heading" className="events-panel-heading">
        {panel.heading}
      </h2>
      <div className="events-status-area" aria-busy={busy}>
        {renderBody()}
      </div>
      <span ref={liveRef} role="status" aria-live="polite" aria-atomic="true" className="sr-only" />
    </section>
  )
}

type RegisterButtonProps = {
  buttonRef: RefObject<HTMLButtonElement | null>
  working: boolean
  label?: string
  onActivate: () => void
}

/** The page's one filled action. Never `disabled`: it keeps focus. */
function RegisterButton({
  buttonRef,
  working,
  label,
  onActivate,
}: RegisterButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className="trip-control events-primary events-register"
      aria-disabled={working ? true : undefined}
      onClick={() => {
        if (!working) {
          onActivate()
        }
      }}
    >
      {working ? (
        <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
      ) : null}
      {working ? panel.registering : (label ?? panel.register)}
    </button>
  )
}

type SecondaryButtonProps = {
  working: boolean
  label: string
  workingLabel: string
  onActivate: () => void
}

function SecondaryButton({
  working,
  label,
  workingLabel,
  onActivate,
}: SecondaryButtonProps) {
  return (
    <button
      type="button"
      className="trip-control trip-button events-secondary"
      aria-disabled={working ? true : undefined}
      onClick={() => {
        if (!working) {
          onActivate()
        }
      }}
    >
      {working ? (
        <LoaderCircle aria-hidden="true" strokeWidth={2} className="events-spin" />
      ) : null}
      {working ? workingLabel : label}
    </button>
  )
}
