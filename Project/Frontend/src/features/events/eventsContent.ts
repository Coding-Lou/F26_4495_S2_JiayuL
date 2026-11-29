/**
 * Every user-facing string of Group Events (FEATURE-015 section 15). Ids in
 * comments are the specification's. None names a service, a status code, a
 * backend error code, or a cause the browser cannot know (section 14.2), and
 * none talks about seats in a way that presses the reader (section 14.3).
 * The development label (GE19) is not here: it ships only with the fixtures.
 */
export const eventsContent = {
  /** GE1 */
  navLabel: "Events",
  /** Document titles (section 14.1). */
  titles: {
    list: "Group events · Outdoor Trip Companion",
    mine: "My events · Outdoor Trip Companion",
    suffix: " · Outdoor Trip Companion",
  },

  /** GE2, GE3 */
  title: "Group events",
  support: "Scheduled outings with a limited number of seats.",
  /** GE5 */
  nav: { label: "Events", all: "All events", mine: "My events" },

  controls: {
    /** GE6 */
    search: "Search events",
    clearSearch: "Clear search",
    /** GE7, GE8 */
    status: "Status",
    open: "Open",
    cancelled: "Cancelled",
    completed: "Completed",
    all: "All",
    /** GE9–GE11 */
    sort: "Sort by",
    soonest: "Soonest first",
    latest: "Latest first",
  },

  /** GE12 */
  count: (n: number) => (n === 1 ? "1 event" : `${n} events`),
  /** GE13 */
  noMatch: "No events match your search.",
  showAll: "Show all events",
  /** GE15 */
  capped: (shown: number, total: number) =>
    `Showing the first ${shown} of ${total} events. Search to narrow the list.`,
  /** GE16 */
  seats: (taken: number, capacity: number) =>
    `${taken} of ${capacity} seats taken`,
  /** GE17, GE18 */
  rowStatus: { CANCELLED: "Cancelled", COMPLETED: "Completed", OPEN: "" },

  unavailable: {
    /** GE20, GE21 */
    heading: "Event listings aren't available yet.",
    body: "You can still open an event from a link and register there. Events you open or join this session appear under My events.",
  },
  failed: {
    /** GE22 */
    heading: "Events couldn't be loaded.",
    /** GE23, GE24 */
    retry: "Try again",
    working: "Trying again…",
  },
  empty: {
    /** GE25, GE26 */
    heading: "No events yet.",
    body: "Check back later for new group events.",
  },
  /** GE41 */
  loading: "Loading events…",

  /** GE27 */
  back: "Back to events",
  backToMine: "Back to my events",
  /** GE28, GE29 */
  untitled: "Group event",
  reference: (reference: string) => `Event reference ${reference}`,
  /** GE30, GE31 */
  factsUnavailable:
    "Details for this event can't be shown yet. You can still register or check your registration below.",
  factsFailed: "Event details couldn't be loaded.",
  /** GE32 */
  facts: { when: "When", trail: "Trail", seats: "Seats" },
  /** GE33, GE34 */
  viewTrail: "View trail",
  trailUnavailable: "Trail unavailable",
  /** GE35 */
  about: "About this event",
  /** GE36, GE37 */
  wasCancelled: "This event was cancelled.",
  hasEnded: "This event has ended.",
  notFound: {
    /** GE38, GE38b */
    heading: "This event isn't available.",
    body: "It may have been removed, or the link may be wrong.",
    find: "Find events",
  },
  findOther: "Find other events",

  panel: {
    /** GE40 */
    heading: "Registration",
    /** GE42 */
    checking: "Checking your registration…",
    /** GE43, GE44 */
    notRegistered: "You're not registered for this event.",
    allTaken:
      "All listed seats are taken. We'll tell you if registering isn't possible.",
    register: "Register for this event",
    /** GE45, GE46 */
    sending: "Sending your request…",
    registering: "Registering…",
    /** GE47–GE49 */
    processing: "Your request is being processed.",
    processingNotYet: "You're not registered yet.",
    processingSub:
      "You're not registered yet. This page updates when the result is ready.",
    processingCancel: "You'll be able to cancel once you're registered.",
    /** GE50, GE51 */
    delayed: "Still processing. This is taking longer than usual.",
    delayedSub: "Your request hasn't failed, and you aren't registered yet.",
    checkAgain: "Check again",
    /** GE52 */
    checkingShort: "Checking…",
    /** GE53, GE54 */
    confirmed: "You're registered.",
    confirmedSub: "Your seat is confirmed.",
    /** GE55–GE59 */
    cancelQuestion: "Cancel your registration?",
    cancelSub:
      "This gives up your seat. You can register again later if seats are available.",
    keep: "Keep registration",
    cancel: "Cancel registration",
    cancelling: "Cancelling…",
    /** GE60, GE61 */
    review: "Your registration is under review.",
    reviewSub:
      "Your seat is held while this is reviewed. Check back here for the result.",
    checkStatus: "Check status",
    /** GE62, GE63 */
    waitlisted: "You're on the waitlist.",
    waitlistedSub: "No seat is confirmed yet. Check back here for updates.",
    /** GE64–GE70 */
    full: "This event is full.",
    fullSub: "There were no seats left, so your request wasn't accepted.",
    notOpen: "Registration hasn't opened yet.",
    notOpenSub: "Check back later.",
    closed: "Registration is closed.",
    closedSub: "This event is no longer taking registrations.",
    cancelledSub: "Registration is no longer possible.",
    tryAgain: "Try again",
    /** GE71, GE72 */
    notCompleted: "We couldn't complete your registration.",
    notCompletedSub: "You're not registered. You can try again.",
    /** GE73 */
    recovering: "Checking your status…",
    /** GE74–GE76, GE81 */
    unknown: "We couldn't confirm your registration status.",
    unknownSub:
      "Your request may or may not have gone through. Check your status before trying again.",
    unknownCancelSub:
      "We couldn't confirm whether your registration was cancelled. Check your status before trying again.",
    lastKnown: {
      confirmed: "Last known: you were registered.",
      processing: "Last known: your request was being processed.",
      review: "Last known: your registration was under review.",
      waitlisted: "Last known: you were on the waitlist.",
    },
    /** GE77, GE78 */
    unavailable: "We couldn't load your registration status.",
    unavailableSub: "Nothing was changed. Try again to see where you stand.",
    /** GE79, GE80 */
    cancelled: "Your registration was cancelled.",
    notCancelled: "Your registration wasn't cancelled. You're still registered.",
    /** GE82, GE83 */
    noChange: "No change yet.",
    stillUnconfirmed: "We still couldn't confirm your status.",
  },

  mine: {
    /** GE84–GE86 */
    title: "My events",
    support:
      "Events you've opened or joined during this session, with your current registration for each.",
    caption:
      "Registrations made elsewhere or in an earlier session can't be listed yet. Events you're not registered for aren't shown.",
    checkAll: "Check all again",
    /** GE87–GE91 */
    registered: "Registered",
    processing: "Being processed",
    review: "Under review",
    waitlisted: "On the waitlist",
    statusUnavailable: "Status unavailable",
    /** GE92 */
    checkingAll: "Checking your registrations…",
    /** GE93 */
    partial: "Some registrations couldn't be checked.",
    /** GE94, GE95 */
    emptyHeading: "No registrations to show.",
    emptyBody: "Register for an event and it will appear here.",
    findEvents: "Find events",
    /** GE96 */
    allFailed: "Your registrations couldn't be checked.",
    loaded: (n: number) => (n === 1 ? "1 registration" : `${n} registrations`),
  },
} as const
