# Homepage "Upcoming adventures" and public Group Event discovery

Status: implemented 2026-11-30 (FEATURE-015 addendum, PRD section 26). Branch `Dev_Homepage_Events`.

## Behaviour
- A signed-out visitor sees the Hero, then **Upcoming adventures** (eyebrow EXPLORE TOGETHER, up to four event cards, **View all events** to `/events`), then Discover. Signed-in users never see `/` (they go to `/home`).
- `/events` and `/events/:eventId` are public. `/events/mine` and everything personal stay protected.
- **Join event** on a detail page, for a signed-out visitor, starts the existing Keycloak sign-in and returns to the same event (`/events/<uuid>`). Registration is **never** submitted automatically; the signed-in page shows the normal Register button and the QUEUED then CONFIRMED workflow.

## Security
`SecurityConfig` makes exactly `GET /api/group-events` and `GET /api/group-events/{uuid}` public (the id is matched by a UUID pattern, so no other path can match). Join, status, `registrations/me`, cancelling one's own registration, create and admin cancel keep their rules (create and admin cancel need `event-admin`). Tests: `GroupEventPublicReadSecurityTests` (anonymous, authenticated, admin matrix; non-UUID paths stay protected), updated `GroupEventReadApiTests`. Public responses carry no participant, subject, e-mail or registration data (checked by test). A request with an invalid token on a public path is still refused, so the frontend sends no Authorization header on these reads.

## Frontend
Tokenless `publicEventRequest`; subject-free query keys; `UpcomingAdventures` (skeleton, empty, error + retry, no per-card status request); `EventCard` (3:2 lazy image with width/height and a 600/1200 srcset, status chip, "N of M registered" persisted count, **View adventure**); `PublicEventsShell` and an **Events** link in `PublicHeader`; `AnonymousJoinPanel`; `startEventRegistration`. The teaser requests `scope=upcoming&status=OPEN&size=24`, hides titles starting `Demo: ` or `Perf-Lab ` (test records; no backend visibility flag exists), and shows the first four.

## Presentation data (not business data)
`features/events/presentation/demoEventPresentation.ts` maps the five exact seeded titles to a photo, alt text, location, difficulty and a **Demo event** tag. The backend event has no location, difficulty or image field, and no migration was added. Unmapped events show only backend data and the generic local fallback image. Lynn Canyon, Burnaby Mountain and Buntzen Lake are associated with the nearest catalog trail because no catalog trail exists for them (a required field); their trail name is therefore never displayed.

## Verified (real Chrome against the Docker stack, 33 checks, `docs/features/homepage-events-screens/`)
Anonymous homepage with 4 backend cards and loaded local images; no Authorization header, no `/registrations` call and no Keycloak redirect while browsing; one list request; public detail; Join to Keycloak and back to the same event; no join request before the explicit click; QUEUED to CONFIRMED in about 2 s; appears in My Events; cancel shows "Your registration was cancelled."; anonymous personal and admin endpoints all 401; no horizontal overflow at 390, 820 and 1440 px; 1, 2 and 4 card columns.

## Limitations
- Photos: Burnaby Mountain's image is a dusk view toward the North Shore mountains (not Burnaby Mountain itself); Lynn Canyon is a boardwalk (not the suspension bridge); the Stawamus image is a sunset over ridges (the Chief's face is not recognisable). Tags were verified by metadata, not by recognising the scene. See the attribution doc.
- The Deep Cove (full) event is the fifth by date, so it appears on `/events` and not in the four-card teaser.
- Dates and "N of M registered" depend on the seed and on eventually consistent persisted counts.
- A signed-in user reloading `/events` may see the public frame for a moment while the session is restored; the registration panel stays neutral meanwhile.
- Safari, Firefox, real phones and screen readers were not tested.
