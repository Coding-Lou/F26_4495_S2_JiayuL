import { nextPollStep } from "../model/pollSchedule"

type PollerOptions = {
  /**
   * Makes one status read with the run's signal and reports whether the run
   * should go on. `final` marks the read made when the budget ends; a final
   * read always ends the run.
   */
  read: (signal: AbortSignal, final: boolean) => Promise<boolean>
  now?: () => number
  isHidden?: () => boolean
}

export type Poller = {
  readonly running: boolean
  start: () => void
  stop: () => void
}

/**
 * One bounded poll run (spec section 10): a growing schedule, a budget of
 * visible time, a pause while the tab is hidden that does not count, one
 * immediate read on return, and a stop that aborts the read in flight and
 * clears the timer so nothing is sent afterwards.
 */
export function createPoller({
  read,
  now = Date.now,
  isHidden = () => document.visibilityState === "hidden",
}: PollerOptions): Poller {
  let running = false
  let paused = false
  let reading = false
  let index = 0
  let visibleBefore = 0
  let segmentStart: number | null = null
  let timer: number | undefined
  let controller: AbortController | null = null

  const visibleElapsed = () =>
    visibleBefore + (segmentStart !== null ? now() - segmentStart : 0)

  const schedule = () => {
    if (!running || paused || reading) {
      return
    }
    const step = nextPollStep(index, visibleElapsed())
    timer = window.setTimeout(() => {
      timer = undefined
      void perform(step.final)
    }, step.waitMs)
  }

  const perform = async (final: boolean) => {
    if (!running || controller === null) {
      return
    }
    reading = true
    index += 1
    const signal = controller.signal
    let goOn: boolean
    try {
      goOn = await read(signal, final)
    } finally {
      reading = false
    }
    if (!running || signal.aborted) {
      return
    }
    if (final || !goOn) {
      stop()
      return
    }
    schedule()
  }

  const onVisibility = () => {
    if (!running) {
      return
    }
    if (isHidden()) {
      if (!paused) {
        paused = true
        window.clearTimeout(timer)
        timer = undefined
        if (segmentStart !== null) {
          visibleBefore += now() - segmentStart
          segmentStart = null
        }
      }
      return
    }
    if (paused) {
      paused = false
      segmentStart = now()
      if (!reading) {
        // One immediate read on return, then the schedule continues.
        const step = nextPollStep(index, visibleElapsed())
        void perform(step.final && step.waitMs === 0)
      }
    }
  }

  const stop = () => {
    if (!running) {
      return
    }
    running = false
    window.clearTimeout(timer)
    timer = undefined
    document.removeEventListener("visibilitychange", onVisibility)
    controller?.abort()
    controller = null
  }

  return {
    get running() {
      return running
    },
    start() {
      if (running) {
        return
      }
      running = true
      paused = false
      reading = false
      index = 0
      visibleBefore = 0
      controller = new AbortController()
      document.addEventListener("visibilitychange", onVisibility)
      if (isHidden()) {
        paused = true
        segmentStart = null
      } else {
        segmentStart = now()
        schedule()
      }
    },
    stop,
  }
}
