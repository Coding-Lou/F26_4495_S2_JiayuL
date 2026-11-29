import { requestTrailList } from "@/features/trails/api/trailList"
import { isEventId, normalizeEventId } from "../../eventId"
import type { EventStatus, GroupEventFacts } from "../../types/events"
import { EventReadsUnavailable, type EventReads } from "../eventReads"

/**
 * DEVELOPMENT ONLY (FEATURE-015 section 4.4). This module is reached only by
 * the dynamic import in `eventReads.ts`, behind `import.meta.env.DEV` and an
 * explicit flag, so it is not part of a production build.
 *
 * It supplies event FACTS for the real event ids listed in
 * `VITE_GROUP_EVENTS_FIXTURE_IDS`, generated deterministically from a small
 * table so every screen state can be exercised. It never supplies a
 * registration status, never stands in for a `404`, and never touches the
 * session list: join, status, and cancel always go to the real backend.
 */

const NOTICE_WITH_IDS =
  "Development sample data. These event details are samples. Registration status still comes from the real service."
const NOTICE_WITHOUT_IDS =
  "Development sample data is on, but no sample event ids are configured."

type Sample = {
  title: string
  description: string
  status: EventStatus
  capacity: number
  seatsTaken: number
  /** Whole days from today; negative is in the past. */
  dayOffset: number
  startHour: number
  hours: number
}

const SAMPLES: readonly Sample[] = [
  {
    title: "Sample event: Lakeside morning walk",
    description:
      "An easy group walk around a lake, with a stop for photos.\n\nBring water and a light layer. We go at an easy pace.",
    status: "OPEN",
    capacity: 12,
    seatsTaken: 5,
    dayOffset: 3,
    startHour: 9,
    hours: 3,
  },
  {
    title: "Sample event: Forest ridge day hike",
    description: "A moderate day hike with a long view from the ridge.",
    status: "OPEN",
    capacity: 20,
    seatsTaken: 12,
    dayOffset: 7,
    startHour: 8,
    hours: 6,
  },
  {
    title: "Sample event: Waterfall afternoon",
    description: "A short afternoon outing to a waterfall.",
    status: "OPEN",
    capacity: 8,
    seatsTaken: 8,
    dayOffset: 10,
    startHour: 13,
    hours: 3,
  },
  {
    title: "Sample event: Viewpoint sunrise (cancelled)",
    description: "This sample outing was cancelled.",
    status: "CANCELLED",
    capacity: 15,
    seatsTaken: 4,
    dayOffset: 5,
    startHour: 6,
    hours: 4,
  },
  {
    title: "Sample event: Mountain meadow loop",
    description: "A longer loop through an alpine meadow.",
    status: "OPEN",
    capacity: 30,
    seatsTaken: 17,
    dayOffset: 14,
    startHour: 9,
    hours: 7,
  },
  {
    title: "Sample event: Harbour shoreline walk (ended)",
    description: "This sample outing has already taken place.",
    status: "COMPLETED",
    capacity: 18,
    seatsTaken: 18,
    dayOffset: -9,
    startHour: 10,
    hours: 3,
  },
  {
    title: "Sample event: Evening forest stroll",
    description: "A relaxed stroll under the trees before dusk.",
    status: "OPEN",
    capacity: 10,
    seatsTaken: 2,
    dayOffset: 1,
    startHour: 17,
    hours: 2,
  },
  {
    title: "Sample event: Coastal trail day",
    description: "A full day on a coastal trail, with lunch at the beach.",
    status: "OPEN",
    capacity: 25,
    seatsTaken: 9,
    dayOffset: 21,
    startHour: 8,
    hours: 8,
  },
]

function configuredIds(): string[] {
  const raw = import.meta.env.VITE_GROUP_EVENTS_FIXTURE_IDS ?? ""
  const ids: string[] = []
  for (const part of raw.split(",")) {
    const candidate = part.trim()
    if (isEventId(candidate) && !ids.includes(normalizeEventId(candidate))) {
      ids.push(normalizeEventId(candidate))
    }
  }
  return ids
}

/** Today's local date plus `days`, at `hour` local time, as an ISO instant. */
function instantAt(days: number, hour: number): Date {
  const date = new Date()
  date.setHours(hour, 0, 0, 0)
  date.setDate(date.getDate() + days)
  return date
}

async function curatedTrailIds(signal: AbortSignal): Promise<string[]> {
  try {
    const trails = await requestTrailList(signal)
    return trails.map((trail) => trail.id)
  } catch {
    return []
  }
}

function build(
  ids: readonly string[],
  trailIds: readonly string[],
): GroupEventFacts[] {
  return ids.map((id, index) => {
    const sample = SAMPLES[index % SAMPLES.length]
    const start = instantAt(sample.dayOffset, sample.startHour)
    const end = new Date(start.getTime() + sample.hours * 60 * 60 * 1000)
    return {
      id,
      title: sample.title,
      description: sample.description,
      trailId:
        trailIds.length > 0 ? trailIds[index % trailIds.length] : null,
      capacity: sample.capacity,
      seatsTaken: sample.seatsTaken,
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      status: sample.status,
    }
  })
}

export function createFixtureEventReads(): EventReads {
  const ids = configuredIds()

  if (ids.length === 0) {
    // Like production, with the label that says why.
    const unavailable = () => Promise.reject(new EventReadsUnavailable())
    return {
      listEvents: unavailable,
      getEvent: unavailable,
      listMyEvents: unavailable,
      notice: NOTICE_WITHOUT_IDS,
    }
  }

  return {
    notice: NOTICE_WITH_IDS,
    async listEvents(signal) {
      return build(ids, await curatedTrailIds(signal))
    },
    async getEvent(id, signal) {
      const wanted = normalizeEventId(id)
      if (!ids.includes(wanted)) {
        return null
      }
      const all = build(ids, await curatedTrailIds(signal))
      return all.find((event) => event.id === wanted) ?? null
    },
    // Registrations are the real service's. A fixture never says which events
    // the user is registered for.
    listMyEvents: () => Promise.reject(new EventReadsUnavailable()),
  }
}
