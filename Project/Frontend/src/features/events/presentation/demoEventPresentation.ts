/**
 * Presentation metadata for the seeded demonstration events: a photograph,
 * a place name, and a difficulty word. It is frontend-only and separate from
 * the business records: the backend event has no image, location, or
 * difficulty field, so nothing here is read from the API or written to it.
 *
 * An entry is matched by the event's EXACT title. An event without an entry
 * gets the generic fallback photograph and no location or difficulty: nothing
 * is guessed for it. Photo sources, licences, and the alt texts' basis are in
 * `docs/features/homepage-events-image-attribution.md`; the files are in
 * `public/media/events/`, served from the application's own origin.
 */

export type EventPresentation = {
  slug: string
  /** 1200 px wide, 3:2. */
  image: string
  /** 600 px wide, 3:2. */
  image600: string
  /** Describes the photograph; it claims no more than the attribution allows. */
  alt: string
  location: string
  difficulty: string
  /** A local demonstration record, not a real public event. */
  demo: true
  /**
   * The backend event must name a trail, and the curated catalog has none for
   * this place, so the event is attached to the nearest catalog trail. That
   * trail is then not this event's trail: its name and link are never shown.
   */
  trailIsStandIn: boolean
}

function entry(
  slug: string,
  alt: string,
  location: string,
  difficulty: string,
  trailIsStandIn: boolean,
): EventPresentation {
  return {
    slug,
    image: `/media/events/${slug}.jpg`,
    image600: `/media/events/${slug}-600.jpg`,
    alt,
    location,
    difficulty,
    demo: true,
    trailIsStandIn,
  }
}

const BY_TITLE: ReadonlyMap<string, EventPresentation> = new Map([
  [
    "Stawamus Chief Summit Hike",
    entry(
      "stawamus-chief",
      "Sun setting in an orange sky over layered forested mountain ridges near Squamish, British Columbia",
      "Squamish, BC",
      "Challenging",
      false,
    ),
  ],
  [
    "Lynn Canyon Forest Escape",
    entry(
      "lynn-canyon",
      "Wooden boardwalk with a rail winding through a mossy temperate rainforest of tall conifers and ferns",
      "North Vancouver, BC",
      "Easy",
      true,
    ),
  ],
  [
    "Burnaby Mountain Sunset Walk",
    entry(
      "burnaby-mountain",
      "Dusk over Burnaby, British Columbia: lit neighbourhoods below blue mountains under an orange sunset sky",
      "Burnaby, BC",
      "Easy",
      true,
    ),
  ],
  [
    "Buntzen Lake Adventure",
    entry(
      "buntzen-lake",
      "Misty evergreen forest on the shore of a calm lake under pink fog, with a small kayak on the water",
      "Anmore, BC",
      "Moderate",
      true,
    ),
  ],
  [
    "Deep Cove Coastal Hike",
    entry(
      "deep-cove",
      "Calm inlet at dusk with moored boats and a swim platform below forested mountains lit orange by the last sun",
      "North Vancouver, BC",
      "Moderate",
      false,
    ),
  ],
])

/** The generic photograph for an event without an entry, or whose photo fails. Decorative. */
export const FALLBACK_EVENT_IMAGE = {
  image: "/media/events/outdoor-fallback.jpg",
  image600: "/media/events/outdoor-fallback-600.jpg",
} as const

/** The entry for an event's exact title, or undefined. */
export function presentationFor(
  title: string | null,
): EventPresentation | undefined {
  return title === null ? undefined : BY_TITLE.get(title)
}

/**
 * The trail id an event screen may hydrate and show. An event whose entry
 * says its trail is a stand-in has none: the screens show the presentation
 * location instead. Every other event, with or without an entry, shows its
 * trail as before.
 */
export function displayTrailId(event: {
  title: string | null
  trailId: string | null
}): string | null {
  return presentationFor(event.title)?.trailIsStandIn === true
    ? null
    : event.trailId
}
