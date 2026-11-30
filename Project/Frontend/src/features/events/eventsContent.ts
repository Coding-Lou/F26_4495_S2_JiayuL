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
    /** GE6 (Stage 2: the search reads only what is loaded, and says so) */
    search: "Search events",
    searchHint: "Searches the events loaded below, not the whole list.",
    clearSearch: "Clear search",
    /** Stage 2: the scope the server reads. */
    scope: "Show",
    upcoming: "Upcoming",
    past: "Past",
    /** GE7, GE8 */
    status: "Status",
    open: "Open",
    cancelled: "Cancelled",
    completed: "Completed",
    all: "All",
  },

  /** GE12 (Stage 2: the total is the server's; a partial load says so) */
  count: (n: number) => (n === 1 ? "1 event" : `${n} events`),
  countPartial: (loaded: number, total: number) =>
    `Showing ${loaded} of ${total} events`,
  /** The search only sees what is loaded. */
  countMatches: (matching: number, loaded: number) =>
    `${matching} of ${loaded} loaded ${loaded === 1 ? "event matches" : "events match"}`,
  /** GE13 */
  noMatch: "No loaded events match your search.",
  noMatchMore: "Show more events to search further.",
  showAll: "Show all events",
  /** Stage 2: paging. */
  showMore: "Show more events",
  loadingMore: "Loading…",
  moreFailed: "More events couldn't be loaded.",
  refreshFailed: "Events couldn't be refreshed. What's shown may be out of date.",
  /**
   * GE16 (Stage 2): the persisted count of confirmed registrations. It can lag
   * behind, so it is "registered", never a live number of seats left.
   */
  seats: (registered: number, capacity: number) =>
    `${registered} of ${capacity} registered`,
  /** GE17, GE18 */
  rowStatus: { CANCELLED: "Cancelled", COMPLETED: "Completed", OPEN: "" },

  unavailable: {
    /** GE20, GE21 */
    heading: "Event listings aren't available right now.",
    body: "You can still open an event from a link and register there.",
  },
  failed: {
    /** GE22 */
    heading: "Events couldn't be loaded.",
    /** GE23, GE24 */
    retry: "Try again",
    working: "Trying again…",
  },
  empty: {
    /** GE25, GE26 (Stage 2: by scope and status) */
    heading: "No upcoming events yet.",
    body: "Check back later for new group events.",
    past: "No past events.",
    filtered: "No events match these filters.",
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
  facts: {
    when: "When",
    trail: "Trail",
    seats: "Registrations",
    window: "Registration window",
  },
  /** Stage 2: the count is persisted and can lag. */
  countNote: "This count can be a little behind.",
  /** Stage 2: the registration window, as information only. */
  opens: (moment: string) => `Opens ${moment}`,
  closes: (moment: string) => `Closes ${moment}`,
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
      "This event may be full. You can still try to register, and we'll tell you if it isn't possible.",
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

  /** Public discovery: the event card and the homepage section. */
  card: {
    status: {
      open: "Open",
      full: "Registration full",
      closed: "Registration closed",
      cancelled: "Cancelled",
      completed: "Completed",
      notYetOpen: "Opens soon",
    },
    demoTag: "Demo event",
    view: "View adventure",
  },
  upcoming: {
    eyebrow: "EXPLORE TOGETHER",
    heading: "Upcoming adventures",
    description:
      "Meet fellow outdoor enthusiasts and join curated adventures across British Columbia.",
    viewAll: "View all events",
    loading: "Loading upcoming adventures…",
    emptyLine: "No adventures are scheduled right now. Check back soon.",
    failedLine: "Upcoming adventures couldn't be loaded.",
    retry: "Try again",
    retrying: "Trying again…",
    listLabel: "Upcoming adventures",
  },
  /** An anonymous visitor on an event page: the registration panel's place. */
  join: {
    button: "Join event",
    working: "Opening sign-in…",
    signInLine: "Sign in to join this adventure.",
    maybeFull: "This event may be full.",
    maybeFullSub: "The registered count can be a little behind.",
  },
  /** The place a presentation entry gives an event. */
  location: "Location",

  mine: {
    /** GE84–GE86 */
    title: "My events",
    support:
      "Your registrations, plus requests you've made this session that are still being processed.",
    caption:
      "A request that is still being processed appears here until it is saved with your other registrations.",
    /** Stage 2: only when the adapter cannot list registrations (development fixtures). */
    sessionOnly: {
      support:
        "Events you've opened or joined during this session, with your current registration for each.",
      caption:
        "Registrations made elsewhere or in an earlier session can't be listed yet. Events you're not registered for aren't shown.",
    },
    checkAll: "Check all again",
    /** GE87–GE91 */
    registered: "Registered",
    processing: "Being processed",
    review: "Under review",
    waitlisted: "On the waitlist",
    statusUnavailable: "Status unavailable",
    /** Stage 2: persisted registrations that are no longer active. */
    registrationCancelled: "Registration cancelled",
    notCompleted: "Not completed",
    /** GE92 */
    checkingAll: "Checking your registrations…",
    /** GE93 */
    partial: "Some registrations couldn't be checked.",
    /** GE94, GE95 */
    emptyHeading: "No registrations to show.",
    emptyBody: "Register for an event and it will appear here.",
    emptyPast: "No past registrations to show.",
    emptyPastBody: "Events you registered for appear here after they have ended.",
    showMore: "Show more registrations",
    moreFailed: "More registrations couldn't be loaded.",
    /** Stage 2: when the persisted list can't be read. */
    listFailed: "Your registrations couldn't be loaded.",
    findEvents: "Find events",
    /** GE96 */
    allFailed: "Your registrations couldn't be checked.",
    loaded: (n: number) => (n === 1 ? "1 registration" : `${n} registrations`),
  },
} as const
