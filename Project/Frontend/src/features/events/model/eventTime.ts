/**
 * Event times for the viewer (FEATURE-015 sections 7.3, 8.2): shown in the
 * viewer's own time zone, because the event's is not known. No relative text
 * ("in 3 days") and no countdown.
 */

const LOCALE = "en-US"

function parse(iso: string | null): Date | null {
  if (iso === null) {
    return null
  }
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Whether a value is an ISO instant that parses. */
export function isInstant(value: unknown): value is string {
  return typeof value === "string" && parse(value) !== null
}

const longDate = new Intl.DateTimeFormat(LOCALE, {
  weekday: "long",
  year: "numeric",
  month: "long",
  day: "numeric",
})

const time = new Intl.DateTimeFormat(LOCALE, {
  hour: "numeric",
  minute: "2-digit",
})

const timeWithZone = new Intl.DateTimeFormat(LOCALE, {
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
})

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  )
}

/** "Saturday, December 6, 2026", or null when the instant is unusable. */
export function formatEventLongDate(iso: string | null): string | null {
  const date = parse(iso)
  return date === null ? null : longDate.format(date)
}

/** "9:00 AM". */
export function formatEventTime(iso: string | null): string | null {
  const date = parse(iso)
  return date === null ? null : time.format(date)
}

/** "Sat, Dec 6", with the year added outside the current year. */
export function formatEventShortDate(
  iso: string | null,
  now: Date = new Date(),
): string | null {
  const date = parse(iso)
  if (date === null) {
    return null
  }
  const parts = new Intl.DateTimeFormat(LOCALE, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  })
  return parts.format(date)
}

/**
 * The "When" fact: the long date, then the time range and zone
 * ("9:00 AM – 3:00 PM PST"). A range over several days shows both dates.
 * Only the start known: its date and time. Null when the start is unusable.
 */
export function formatEventWhen(
  startsAt: string | null,
  endsAt: string | null,
): { date: string; time: string | null } | null {
  const start = parse(startsAt)
  if (start === null) {
    return null
  }
  const end = parse(endsAt)

  if (end === null || end.getTime() < start.getTime()) {
    return { date: longDate.format(start), time: timeWithZone.format(start) }
  }
  if (sameDay(start, end)) {
    return {
      date: longDate.format(start),
      time: `${time.format(start)} – ${timeWithZone.format(end)}`,
    }
  }
  return {
    date: `${longDate.format(start)} – ${longDate.format(end)}`,
    time: `${time.format(start)} – ${timeWithZone.format(end)}`,
  }
}

const moment = new Intl.DateTimeFormat(LOCALE, {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
})

/** "Sat, Dec 6, 2026, 9:00 AM PST" for the registration window; null when unusable. */
export function formatEventMoment(iso: string | null): string | null {
  const date = parse(iso)
  return date === null ? null : moment.format(date)
}
