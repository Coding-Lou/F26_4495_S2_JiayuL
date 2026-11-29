import { eventsContent } from "../eventsContent"
import type { RegistrationSignal, RegistrationState } from "./registrationMachine"

const panel = eventsContent.panel

export type LineIcon = "none" | "spinner" | "clock" | "check" | "hourglass"

/** The words of a state (spec section 9.2): its line and its sub lines. */
export type StateText = {
  icon: LineIcon
  line: string
  subs: string[]
}

/**
 * The text of every state that has a line. Mapping from backend signals to
 * states is the machine's; this is presentation only. Nothing here uses the
 * words of section 14.2.
 */
export function stateText(state: RegistrationState): StateText | null {
  switch (state.kind) {
    case "checking":
    case "event-not-found":
      return null

    case "not-registered":
      return { icon: "none", line: panel.notRegistered, subs: [] }

    case "joining":
      return { icon: "spinner", line: panel.sending, subs: [] }

    case "processing":
      return {
        icon: "clock",
        line: panel.processing,
        subs: [panel.processingSub, panel.processingCancel],
      }

    case "processing-delayed":
      return { icon: "clock", line: panel.delayed, subs: [panel.delayedSub] }

    case "confirmed":
      return {
        icon: "check",
        line: panel.confirmed,
        subs: [panel.confirmedSub],
      }

    case "cancelling-confirm":
    case "cancelling":
      return {
        icon: "none",
        line: panel.cancelQuestion,
        subs: [panel.cancelSub],
      }

    case "review":
      return { icon: "clock", line: panel.review, subs: [panel.reviewSub] }

    case "waitlisted":
      return {
        icon: "hourglass",
        line: panel.waitlisted,
        subs: [panel.waitlistedSub],
      }

    case "rejected":
      switch (state.reason) {
        case "FULL":
          return { icon: "none", line: panel.full, subs: [panel.fullSub] }
        case "NOT_OPEN":
          return { icon: "none", line: panel.notOpen, subs: [panel.notOpenSub] }
        case "CLOSED":
          return { icon: "none", line: panel.closed, subs: [panel.closedSub] }
        case "CANCELLED":
          return {
            icon: "none",
            line: eventsContent.wasCancelled,
            subs: [panel.cancelledSub],
          }
      }
      return null

    case "not-completed":
      return {
        icon: "none",
        line: panel.notCompleted,
        subs: [panel.notCompletedSub],
      }

    case "unknown": {
      if (state.recovering) {
        return { icon: "spinner", line: panel.recovering, subs: [] }
      }
      const subs: string[] = [
        state.origin === "cancel" ? panel.unknownCancelSub : panel.unknownSub,
      ]
      if (state.lastKnown !== null) {
        subs.push(panel.lastKnown[state.lastKnown])
      }
      return { icon: "none", line: panel.unknown, subs }
    }

    case "status-unavailable":
      return {
        icon: "none",
        line: panel.unavailable,
        subs: [panel.unavailableSub],
      }
  }
}

/**
 * What the live region says for a state that was entered (spec section 9.6):
 * the state's line, with the first sentence of its sub line for processing.
 * Null for states that say nothing themselves.
 */
export function announcementOf(state: RegistrationState): string | null {
  switch (state.kind) {
    case "checking":
    case "event-not-found":
    case "cancelling-confirm":
    case "cancelling":
      return null
    case "processing":
      return `${panel.processing} ${panel.processingNotYet}`
    default:
      return stateText(state)?.line ?? null
  }
}

/** The one-shot messages of section 9.6, re-announced every time. */
export function signalText(signal: RegistrationSignal): string {
  switch (signal.kind) {
    case "no-change":
      return panel.noChange
    case "still-unconfirmed":
      return panel.stillUnconfirmed
    case "cancelled":
      return panel.cancelled
  }
}
