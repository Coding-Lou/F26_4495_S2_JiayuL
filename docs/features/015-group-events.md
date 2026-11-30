# FEATURE-015 — Group Events

| | |
|---|---|
| Status | **SPECIFIED — awaiting lead approval (2026-11-29).** Written by `ui-ux`; no code changed |
| Date | 2026-11-29 |
| Roadmap | Frontend-only feature approved by the user on 2026-11-29 (PRD §26; `CLAUDE.md` roadmap). The freeze stays active for everything else |
| Routes | New: `/events`, `/events/mine`, `/events/:eventId`. New header link **Events** |
| Backend | `activity-service` (branch `Dev_activity-service`, not merged). Binding contract: `docs/features/015-group-events-api-contract.md`, cited as "CD §x". **No read API for events exists** (CD §4) |
| Depends on | FEATURE-002 (session, subject binding, sign-out cleanup), FEATURE-004 (trail detail query, `tripRoutes`), FEATURE-013 (shell, sheet, list-row and skeleton conventions, `TripHeader` / `HomeHeader`) |
| Sources of truth | `CLAUDE.md` → PRD §4, §14, §15, §19.4, §20, §26 → `FRONTEND_CONTEXT.md` → `DESIGN_SYSTEM.md` → CD → specs 013, 014 |

How to read this document.

| Reader | Sections |
|---|---|
| Lead / user | 1–3, 5, 17–20 |
| `frontend` | 3, 4, 6–14, 19 |
| `qa` | 15, 16 |

Notation. "PRD §x", "FC §x", "DS §x", "013 §x" are the existing documents; a bare "§x" is this document. Decisions `D…`, copy ids `GE…`, acceptance criteria `AC-…`. Sizes are px; colours are DS §8 tokens; "`ink` 0.12" is `ink` at 12 %. Size tiers as 013: **XL** ≥1680, **L** 1440–1679, **M** 1280–1439, **S** 1024–1279, **T** 768–1023, **N** <768 (validated to 320). There is no cinematic media on these screens: the shell is the trip shell's solid `ink` base with a `paper` sheet (013 §10.1).

---

## 1. Purpose and Scope

**Problem.** The backend can admit a user to a seat-limited group outing, but the product has no place to find an event, read it, register, see the real result of an asynchronous registration, or cancel.

**User questions answered.** "Is there an outing I can join?" (Events), "Am I in?" (Event detail registration panel), "What have I registered for?" (My events).

**Journey position.** A side branch beside the main journey (PRD §4): reached from the header, never from the planner or Trail Detail. It does not feed Plans, Gear, or Memories.

**In scope.** Event discovery (list, text search, status filter, sort); Event detail with the registration panel; My events; the data-adapter boundary; the dev-only fixtures.
**Out of scope** (§18): creating / hosting / editing / publishing / administering events, any waitlist logic, notifications, calendars, sharing, payments, organizer tools.

## 2. Approved Decisions (not reopened)

| Id | Decision |
|---|---|
| D1 | Authenticated only. Header link **Events**, placed after **Plans** (PRD §14: Planner, Plans, Events, Gear, Memories). Routes `/events`, `/events/mine`, `/events/:eventId` |
| D2 | No creating, hosting, editing, publishing, or admin UI. `POST /api/group-events` is never called |
| D3 | Event reads go through one **adapter interface** (§4). Production = an explicit "not available" implementation. A dev-only fixture adapter exists behind `import.meta.env.DEV` **and** an explicit env flag, loaded by dynamic import so it is absent from the production bundle |
| D4 | Join, status, and cancel always call the real backend, in every mode. Fixture data never reaches the registration layer |
| D5 | The registration panel needs only an event id. It works when event facts are unavailable |
| D6 | The UI state is derived from the last authoritative backend response (CD §3). Never optimistic. Unknown is never failure and never success. `QUEUED` / `PENDING` are never a waitlist |
| D7 | Event facts, when an adapter supplies them: title, description, trailId, capacity, seatsTaken, startsAt, endsAt, status `OPEN | CANCELLED | COMPLETED`. The registration window is **not** available; eligibility is never computed from time |
| D8 | Production My events = events whose ids this user touched in this session, each state re-read from the backend, stored per user in session storage (§4.5), and said so in the UI |

New design decisions made by this spec:

| Id | Decision |
|---|---|
| D9 | The registration state is held per `(subject, eventId)` in one state holder (not per component) so there is exactly one poll loop and one in-flight join per event (§9, §10) |
| D10 | **Register is offered only after a status read has succeeded** on this visit. While the first read is pending or has failed, no Register control exists (prevents a blind duplicate join; CD §3 rule for `unknown`, extended to the first read) |
| D11 | Join and cancel requests are **not aborted by navigation** (an abort would make the outcome ambiguous). Reads and polling are aborted |
| D12 | An adapter fact of `CANCELLED` or `COMPLETED` replaces Register with a neutral line (§9.3). Seats, "full", and time never disable or replace Register; the backend's `409` is the authority |
| D13 | Event list rows show a registration state only from a **fresh snapshot** already in memory (≤ 5 min old). No request per row, ever |
| D14 | My events omits events the user is not registered for (state `NOT_REGISTERED`); it never hides an event whose state it could not read |

---

## 3. Routes, Navigation, and User Flow

### 3.1 Routes

| Route | Screen | Notes |
|---|---|---|
| `/events` | Event discovery | Protected. Lazy chunk. `mine` is a static segment and is never parsed as an id |
| `/events/mine` | My events | Protected |
| `/events/:eventId` | Event detail + registration panel | Protected. `eventId` must be a UUID; anything else renders **event-not-found** (§12) with **no request** |

Signed-out visitors follow the existing gate (PRD §16); the return destination is the pathname (`returnDestination.ts` must accept `/events`, `/events/mine`, `/events/<uuid>`).

### 3.2 Header (TripHeader and HomeHeader)

- **Events** (GE1) after **Plans**: DOM and visual order = brand, Plans, Events, Gear, Memories, identity, Sign out (HomeHeader: brand, New Plan, then the same). Below 768 it is a row in the Menu in the same position. Same `trip-nav-link` / `home-nav-link` and `menu-link` classes; no header redesign.
- `aria-current="page"` (DS §36.8 treatment) on the TripHeader link at `/events` **exactly**, not on `/events/mine` or a detail page. The HomeHeader has no current-page marking today and gains none.

### 3.3 In-page navigation

`/events` and `/events/mine` carry a two-link `nav` (`aria-label` "Events", GE5): **All events** (`/events`) and **My events** (`/events/mine`); the current one has `aria-current="page"`. It is a pair of text links with a 2px `ink` underline on the current one (DS §36.8: shape, not hue), 44 tall, `ink` 16/24 weight 600 (current) / 500 (other), 24 apart; not tabs, not pills.

Event detail has a **Back row** on the `ink` base above the sheet (DS §37.2): a `Link` with a 16px `ChevronLeft`, `snow` 14/20 weight 600, 44 tall. Target and label: **Back to events** → `/events` (GE27); when the user came from My events (router state `from: "mine"`, set only by that page's rows), **Back to my events** → `/events/mine`. A direct visit or reload always shows **Back to events**. Hover: 2px underline at 4px offset; focus: DS §18 ring.

### 3.4 Flows

1. **Discover → register.** Header Events → `/events` → open a row → detail → Register → processing → confirmed (§9).
2. **Link in.** A link to `/events/<id>` works in any mode: the panel needs only the id.
3. **Follow up.** Detail → Back, or header → Events → My events → open a row.
4. **Cancel.** Detail, confirmed → Cancel registration → confirm → status read decides.
5. No exit into Plans, Gear, Memories, or the planner. The only outward link is **View trail** (to the existing authenticated Trail Detail) on an event that has a trail.

---

## 4. Data Sources and Adapter Rules

### 4.1 Event facts type

`GroupEventFacts`: `id` (uuid), `title`, `description`, `trailId` (uuid), `capacity` (integer), `seatsTaken` (integer), `startsAt`, `endsAt` (ISO instants), `status` (`OPEN | CANCELLED | COMPLETED`). It mirrors `GroupEventResponse` (CD §2) minus `createdAt`. A field that fails a basic shape check (non-integer capacity, a missing title, an unparsable instant) makes that **field** absent in the UI (§8.6), never a zero or a guess; a missing `id` drops the event.

### 4.2 Adapter interface (a design contract; naming is the frontend's)

| Method | Returns | Failure |
|---|---|---|
| `listEvents(signal)` | `GroupEventFacts[]` | `EventReadsUnavailable` (no read API) or `EventReadsFailed` (transient) |
| `getEvent(id, signal)` | `GroupEventFacts`, or `null` when the adapter has no facts for that id | same two errors; an adapter that can prove the event does not exist may throw `EventNotFound` (treated as §12 event-not-found) |
| `listMyEvents(signal)` | `GroupEventFacts[]` of events the user is registered for | same two errors |
| `notice` (optional property) | Text for the dev label (§4.4), present only on the fixture adapter | n/a |

`EventReadsUnavailable` is a **typed, deterministic, expected** outcome: the UI renders the designed limited state (§12) with no Retry (a retry cannot change it) and **never** an empty list, a zero, or an error alert. `EventReadsFailed` is the only transient failure and shows an error state with **Try again**.

The adapter provides **facts only**. It never provides registration status. `getEvent` returning `null` means "facts unavailable" (§8.6); only the registration endpoints' `404 EVENT_NOT_FOUND` means the event does not exist.

### 4.3 Production adapter

All three methods throw `EventReadsUnavailable` synchronously-as-rejection (no network request). Consequences, all designed:

- `/events`: limited state (§12). No list, no filter controls, no count.
- `/events/:id`: facts unavailable (§8.6); the registration panel fully works.
- `/events/mine`: `listMyEvents` is unavailable, so the page uses the **session list** (§4.5) and `getEvent(id)` is also unavailable, so rows show the fallback title (§11.2).

When a real read API arrives only the adapter changes; screens keep the same states.

### 4.4 Development fixtures

- Active only when `import.meta.env.DEV === true` **and** `VITE_GROUP_EVENTS_FIXTURES === "true"`. The selection is a statically analysable branch with a dynamic `import()` so the fixture module, its strings, and its ids are not in the production bundle (AC-6). A production build or `vite preview` ignores the flag.
- Fixture event ids come from `VITE_GROUP_EVENTS_FIXTURE_IDS` (comma-separated **real** backend event UUIDs; the registration layer must reach real events). With the flag on and no valid ids, the fixture adapter behaves like production (`EventReadsUnavailable`) and the label says "No sample event ids configured." Fixture trail ids are the curated catalog from the existing public `GET /api/trails`; if that read fails the facts carry no `trailId` and the trail line reads "Trail unavailable".
- Rows are generated deterministically from the ids, cycling a small table so every UI state can be exercised: statuses (mostly `OPEN`, one `CANCELLED`, one `COMPLETED`), capacities 8–30, one row with `seatsTaken === capacity`, start times relative to the current day. **Every fixture title starts with "Sample event:"**, so even a cropped screenshot discloses it.
- **Visible label (GE19):** whenever the fixture adapter is active, every Events screen shows one band directly under the title block: fill `ink` 0.04, radius 12, padding 12 16, a 16px `FlaskConical` icon, `ink` 14/20 weight 500, text from the adapter's `notice` (so the string ships only with fixtures). Not `role="alert"`; static; not dismissible. The detail page shows it above the facts. It is never shown in production because the property does not exist there.
- Fixtures never produce a registration status, never stand in for a `404`, and never populate the session list.

### 4.5 Session list (production My events)

- Storage key `outdoor-trip-companion.events`, version 1, in **session storage**: `{ v: 1, owner: <token sub>, ids: [<lowercased uuid>, …] }`, most recently touched first, **at most 20**. Nothing else: no status, no title, no token.
- Bound to the subject exactly like `plannerSession` / `loadoutStorage` (FC §7): read only once the subject is known; discarded whole on a bad shape or another owner; never written without an owner; removed on sign-out, session expiry, and sessionless startup (a boundary beside `PlannerSessionBoundary` in `AppProviders`).
- **An id is recorded** (moved to the front) when: the user activates Register for it (before the request is sent), or a detail visit's first status read returns any response other than `404 EVENT_NOT_FOUND`. An id whose first read fails (unknown) is **not** recorded until a read succeeds or the user joins. A `404` from any read removes the id.
- The same list is used in fixtures mode.

### 4.6 Registration reads and snapshots

The registration layer (join / status / cancel) is an authenticated request layer like `plans/api/planRequest.ts` (`authenticatedApiRequest()`, 20 s limit, `AbortSignal`, best-effort `ProblemDetail.code` parsing; CD §1–§2). The last authoritative response per `(subject, eventId)` is kept in memory as a **snapshot** with its read time, cleared on sign-out (`queryClient.clear()` pattern). Snapshots feed event-list rows (D13) and "last known" text (§9). They are never persisted.

---

## 5. Information Hierarchy

| Screen | First | Second | Third | Secondary |
|---|---|---|---|---|
| Event discovery | The page title and the event rows (dates and names) | Search and filter | Seats and (when known) the user's state | Dev label, sort |
| Event detail | Event name and when | The registration panel (the one interactive centre) | Trail, seats, description | Dev label, event reference |
| My events | Each event and the user's state in it | The honesty caption | Refresh | — |

Detail's dominant action is **Register for this event**, the page's only `conifer` control. Nothing else on the page is filled. Discovery has no filled action; My events has one only in its empty state.

---

## 6. Shared Layout

- **Shell.** `TripShell` + `TripHeader`, solid `ink` base, scoping class `events` (feature CSS `events.css` under that class in `@layer components`, like `my-plans.css`). The document scrolls; the header scrolls away.
- **Sheet.** The DS §36.2 collection sheet exactly as 013 §10.1: `paper`, radius 24 (20 on N), width `min(100vw − 2 × gutter, 1600)`, padding 56 / 48 / 40 / 32 / 32 / 20 (16 below 360). Event detail uses the single-entry cap of 1440 (DS §37.2).
- **Title block.** `h1` `ink` 36/42 (XL, L), 32/38 (M, S, T), 28/34 (N), weight 600, −0.02em, `tabindex="-1"`, no ring. Support line 8 below, `stone` 16/24 (14/20 N). Dev label 16 below (when active). In-page nav 24 below (list and My events). 32 to the content.
- **Controls** (reuse recipes; nothing new): primary = `conifer`, `snow` 16/24 weight 600, 44 tall, radius 12, padding 0 20, hover `conifer-deep`, pressed `conifer-press`; secondary on paper = no fill, 1px `stone` border, `ink` 14/20 weight 600, 40 tall (44 coarse), radius 10, padding 0 16 (the View trail recipe); quiet text button = `ink` 14/20 weight 600, 36 / 44 coarse, radius 10, padding 0 10, hover underline + `ink` 0.04, pressed `ink` 0.08; destructive confirm = DS §36.9 (`ember` fill, `snow` 14/20 weight 600, 4.8:1). Focus: DS §18 ring everywhere. Cursor `pointer` on actions, `progress` while working. No control uses the native `disabled` attribute for in-flight states: they use `aria-disabled="true"` and ignore activation, so focus is never lost.
- **Icons:** lucide, 16px, `strokeWidth` 2, `aria-hidden`; words always visible.

---

## 7. Event Discovery (`/events`)

### 7.1 Composition (≥1024)

Title block → dev label (if any) → in-page nav → controls row → result line → list. The list column is `max-width: 1040`, start-aligned with the title; at XL / L the unused width is deliberate whitespace (DS §36.2: extra width becomes space). No cards, no grid, no map, no counts summary beyond §7.4.

### 7.2 Controls row (shown only in the **ready** state)

One row at ≥768 (`display: flex; flex-wrap: wrap; gap: 12 16; align-items: end`), stacked and full width on N, 12 apart.

| Control | Geometry and behavior |
|---|---|
| **Search events** (GE6) | `input type="search"` with a visible label above (`ink` 14/20 weight 600, 4 gap), `snow` field, 1px `stone` border, radius 10, 44 tall, 16px `Search` icon inside the start, width 320 (flex 1, max 360; full width N). Filters titles by case-insensitive substring over what the adapter returned; instant; no request. A **Clear search** icon button (36 circle, 44 coarse; `X`) appears inside the end only when non-empty; Escape in the field clears it. Never `maxlength` |
| **Status** (GE7) | A native radio group in a `fieldset` with a visible legend (DS §36.6 filter pills): pills 36 tall (44 coarse), radius 9999, 14/20 weight 600, unchosen 1px `ink` 0.16 outline, chosen solid `ink` with `snow`. Options: **Open**, **Cancelled**, **Completed** (GE8), plus **All** when ≥ 2 of them exist in the data. Only statuses present in the data are offered; the whole group is hidden when there is exactly one. Default = **Open** when present, otherwise **All**. No counts on pills |
| **Sort by** (GE9) | Native `select` with a visible label, 44 tall, same field recipe. **Soonest first** (default, `startsAt` ascending) / **Latest first**. Ties: title, then id. Hidden when fewer than 2 events pass the filters |

Controls are never required to read the list; defaults produce a complete, sensible list.

### 7.3 Event row

Rows are a typographic list (the 013 logbook feel), not cards: a `ul`, each `li` holding exactly **one `a`** (the whole row) to `/events/<id>`. Entries are separated by 1px `ink` 0.12 rules (top of each, plus the last's bottom).

Geometry (≥768): grid `var(--date-col) minmax(0, 1fr) auto`, column-gap 24 (16 at S, T), padding 16 12, radius 12, `align-items: start`; `--date-col` 128 (XL–M), 112 (S, T).

| Part | Content and style |
|---|---|
| Date (col 1) | Short weekday and date ("Sat, Dec 6"; year added when not the current year) `ink` 16/22 weight 600; below it 4, the start time ("9:00 AM") `stone` 14/20 weight 500. `aria-hidden` (the accessible name carries the long form) |
| Title (col 2) | `ink` 18/24 weight 600, 2-line clamp, `overflow-wrap: anywhere` |
| Trail line (col 2) | 4 below, `stone` 14/20: trail name · difficulty · distance (F9 formatters; null parts omitted with their separator). Trail hydration reuses `trailDetailQueryOptions` per distinct trail id of the **displayed** rows (≤ 50), as 013 §9. Loading = bar 40 % × 12, `ink` 0.08; `404` = "Trail unavailable" (GE34); other failure = line omitted (the event stays usable); no trail id = line omitted |
| Seats (col 3) | `ink` 14/20 weight 500, end-aligned, `nowrap`: **GE16** "12 of 20 seats taken". Omitted when either number is invalid |
| State (col 3) | 4 below the seats, end-aligned, one line, **only** when D13 permits it (fresh snapshot in an active state): 16px icon + `ink` 14/20 weight 600. Registered (`CircleCheck`, `conifer`), Being processed (`Clock`, `stone`), Under review (`Clock`, `stone`), On the waitlist (`Hourglass`, `stone`). Words from §11.3. Not-registered, not-completed, unknown, and stale snapshots show **nothing** (never "Not registered"). Icons never carry meaning alone |
| Event status | When `CANCELLED` / `COMPLETED`, the status word (GE17 / GE18) replaces the State slot: `stone` 14/20 weight 500, no icon. A cancelled / completed event with a known registration shows both, status word first |
| Accessible name | "{title}, {long date}, {time}[, {seats}][, {state}][, Cancelled|Completed]" via `aria-labelledby` of the real text nodes (the visible short date is `aria-hidden`, a visually hidden long date supplies the name); description = trail line |

States (150 ms colour, `--ease-ui`): hover (fine pointer) fill `ink` 0.04 + title underline (1px, offset 3); pressed `ink` 0.08; focus-visible DS §18 ring (radius 12; no clipping ancestor). Forced colours: rules in `CanvasText`.

N (<768): no date column; padding 14 8; line 1 = short date · time, `ink` 14/20 weight 600; line 2 = title 16/22 weight 600; line 3 = trail line; line 4 = seats; line 5 = state. All text left-aligned.

### 7.4 Result line and cap

Under the controls, 16 above the list: `ink` 14/20 weight 500, **GE12** "12 events" / "1 event" (the count after search and status filter). At most **50** rows are rendered; beyond that **GE15** "Showing the first 50 of {N} events. Search to narrow the list." (`stone` 14/20, 12 below the list). The count line is a polite status region (debounced 400 ms, change-only): the count is announced after the user types, not on load.

### 7.5 States

| State | Composition |
|---|---|
| Loading | Title block real; skeleton rows in the exact row geometry (date bar 80 × 14, title bar 55 % × 16, trail bar 35 % × 12, `ink` 0.08, radius 6, static, `aria-hidden`); region `aria-busy="true"`; hidden status "Loading events…" (GE41). No controls rendered while loading |
| Ready | §7.1–§7.4 |
| Unavailable (production, `EventReadsUnavailable`) | No controls, no list, no count. One start-aligned column, max-width 560, 8 below the nav: `h2` GE20 (`ink` 22/28 weight 600, `tabindex="-1"`), 8, GE21 `stone` 16/24, 24, **My events** (secondary on paper, `Link` to `/events/mine`). **Not** `role="alert"`, no `ember`, no Try again |
| Failed (`EventReadsFailed`) | Same column: `h2` GE22; 24; **Try again** GE23 (secondary on paper, `RotateCw`; working = `LoaderCircle` + GE24, `aria-disabled`, keeps focus). `role` none; the heading is the focus target after a failed retry. Never the empty state |
| Empty (the adapter returned `[]`) | `h2` GE25, GE26 `stone`. No filters. No call to action (there is no creation) |
| No match | Controls stay; in place of the list: `p` GE13 `ink` 16/24 weight 600, 12 below **Clear search** (secondary on paper) when a query exists, else **Show all events** (switches the status filter to All). A status filter that selects nothing never leaves a blank page |

Focus on arrival: nothing is moved (the user navigated by link; the document title announces the page). After **Try again** resolves to the list, focus moves to the `h1`.

### 7.6 Tablet and mobile

T: same structure; `--date-col` 112; controls wrap to two lines (search full width, then status and sort). N: §7.3 stacked rows; controls stacked and full width; pills wrap (44 tall, 8 gap); row padding 14 8; no horizontal scroll to 320.

---

## 8. Event Detail (`/events/:eventId`)

### 8.1 Composition

Back row (on `ink`) → sheet (cap 1440) containing a grid. DOM order: **header block → registration panel → about**. Source order is reading order and Tab order at every width.

| Tier | Layout |
|---|---|
| ≥1280 (XL, L, M) | Two columns: `minmax(0, 1fr) 400px`, gap 48. Left: header block, then About (grid rows 1 and 2). Right: the panel spanning both rows, `position: sticky; top: 24` when the viewport is ≥ 600 tall |
| S 1024–1279 | Same grid with a 360 panel and gap 32 |
| T 768–1023 | One column: header block, panel (`max-width: 560`, start-aligned), About. 32 between blocks |
| N <768 | One column, panel full width, 24 between blocks, sheet padding 20 |

At 1440×900 the left column is ≈ 784 wide and the panel sits beside the title and facts, fully visible on arrival without scrolling.

### 8.2 Header block

| Part | Specification |
|---|---|
| Dev label | When fixtures are active (§4.4), the label sits **above the `h1`**, 16 above it |
| `h1` | The event title (§8.1 `h1` sizes). Fallback **GE28 "Group event"** when facts are unavailable |
| Status line | Only for `CANCELLED` / `COMPLETED`: 8 below, `ink` 16/24 weight 600, GE36 "This event was cancelled." / GE37 "This event has ended." |
| Reference | Always, 8 below: GE29 "Event reference {first 8 characters of the id, upper-case}" `stone` 14/20 (a human-checkable reference; never the full UUID, never technical wording) |
| Facts | 24 below. A `dl` stacked (gap 16): `dt` GE32 `stone` 14/20; `dd` `ink` 16/24 weight 600 |
| — When | Long date, then the time range and zone: "Saturday, December 6, 2026" / "9:00 AM – 3:00 PM PST" (viewer's local zone via `Intl`, short zone name). A range spanning days shows both dates. No relative text ("in 3 days"), no countdown |
| — Trail | Trail name (`ink` 16/24 weight 600), under it `stone` 14/20 difficulty · distance (F9), the sample line (`trailContent.sampleData`) for sample trails, and **View trail** GE33 — a quiet text button styled link with a 16px `ChevronRight`, to the existing `trailDetailLocation`. Loading bar; `404` = GE34 and no link; other failure = name omitted, line omitted. Omitted entirely with no `trailId` |
| — Seats | `ink` 16/24 weight 600: GE16 "12 of 20 seats taken". No bar, ring, colour change, countdown, urgency wording, or people wording (D7, §14.3). Omitted when invalid |

### 8.3 About

`h2` GE35 "About this event" (`ink` 22/28 weight 600, 20/26 N), 12 below the long-form description at DS §37.6 (`ink` 18/30, 16/26 below 1280, `max-width: 66ch`, `white-space: pre-line`, rendered as text, never HTML or Markdown). Not rendered when the description is absent. The whole About block is omitted, with no heading, when facts are unavailable.

### 8.4 Registration panel (frame)

`section` labelled by its `h2` GE40 "Registration"; `snow`, 1px `ink` 0.12 border, radius 20, padding 24 (20 on N), no shadow. Contents: `h2` (`ink` 18/24 weight 600), then the **status area** (§9), then one hidden live region. The status area has `min-height: 168` (≥768) so checking → result never moves the panel's neighbours more than one line; it is `aria-busy="true"` while a request is in flight.

### 8.5 Loading

Facts loading: title bar 60 % × 28 under a real `h1`-sized slot (hidden text GE28 for assistive technology), fact bars, About bars; static. The panel does **not** wait: its first status read starts at mount, in parallel (D5).

### 8.6 Facts unavailable or failed

| Case | Composition |
|---|---|
| Adapter unavailable (production) | `h1` GE28; reference line; in place of the facts and About, one `p` GE30 (`ink` 16/24, max-width 560) |
| `getEvent` → `null` | Same |
| `EventReadsFailed` | Same as above with GE31 in place of GE30 plus **Try again** (secondary on paper; re-requests facts only; the panel is untouched) |
| A single invalid field | That row is omitted. Never a placeholder value |

None of these is `role="alert"` and none blocks the panel.

### 8.7 Event-not-found

Only the registration layer decides this (`404 EVENT_NOT_FOUND` on any call) or a non-UUID id (no request). The whole sheet content is replaced by one start-aligned column, max-width 480: `h1` GE38 "This event isn't available." (`tabindex="-1"`, focused on entry), 8, GE38b `stone` 16/24, 24, **Find events** (secondary on paper, `Link` to `/events`). The id is removed from the session list (§4.5). If facts had loaded they are hidden: the backend is the authority.

---

## 9. Registration Panel: States, Controls, Transitions

### 9.1 State holder (per subject + event)

States: `checking`, `not-registered`, `joining`, `processing`, `processing-delayed`, `confirmed`, `review`, `waitlisted`, `rejected(FULL | NOT_OPEN | CLOSED | CANCELLED)`, `not-completed`, `unknown` (carries an optional `lastKnown` from the backend), `status-unavailable`, `event-not-found`, and the transient overlays `cancelling-confirm`, `cancelling`. Mapping from backend signals is **CD §3 verbatim**; this section only adds presentation.

Two additions to CD §3:

- `checking` is the pre-state of every visit: one `GET .../registrations/me` at mount (and on **Try again** after `status-unavailable`).
- `status-unavailable` = the **first** read of a visit failed (any non-404 error): nothing was sent, so the copy does not talk about an uncertain outcome. `unknown` = the outcome of a join or cancel (or a poll that kept failing) is uncertain.
- A join `200` whose body says `NOT_REGISTERED` (not expected) is treated as `unknown` and followed by one status read.
- Any other unmapped `4xx` on join is treated as `unknown`. Nothing here is a "failure" state.

### 9.2 State table

Every line is `ink` 16/24 weight 600 unless noted; "sub" is `stone` 14/20 weight 400 (8 below); controls are 16 below the last text. The status line sits in the **status anchor** (`p tabindex="-1"`, no ring). Copy ids are in §15.

| State | Line (+ icon) | Sub | Controls | In-flight / disabled |
|---|---|---|---|---|
| `checking` | Nothing visible for the first 500 ms; then two static placeholder bars (line 60 % × 16, sub 40 % × 12, `ink` 0.08, instant, no shimmer). Hidden text GE42 for assistive technology | — | **None. No Register** (D10) | Area `aria-busy` |
| `not-registered` | GE43 "You're not registered for this event." | Under the button when the facts show `seatsTaken ≥ capacity`: GE44 "All listed seats are taken. We'll tell you if registering isn't possible." | **Register for this event** (primary, full panel width, 48 tall at ≥1024, 44 below). Hover `conifer-deep`; pressed `conifer-press`; focus ring | See `joining` |
| `not-registered` with facts `CANCELLED` / `COMPLETED` | GE36 / GE37 | — | None. **Find other events** (secondary on paper, `Link` to `/events`) | — |
| `joining` | `LoaderCircle` (16, `ink`, spins; static under reduced motion) + GE45 "Sending your request…" | — | The same button now reads **Registering…** (GE46), `aria-disabled="true"`, keeps focus and place, cursor `progress`; activation ignored (duplicate guard) | Area `aria-busy`; the request is one `POST`, no body, 20 s limit |
| `processing` | `Clock` (16, `ink`) + GE47 "Your request is being processed." | GE48 "You're not registered yet. This page updates when the result is ready." and, on a second `stone` line (4 below), GE49 "You'll be able to cancel once you're registered." | None | Polling (§10). The text never changes while polling (no escalating urgency); no countdown, no progress bar |
| `processing-delayed` | `Clock` + GE50 "Still processing. This is taking longer than usual." | GE51 "Your request hasn't failed, and you aren't registered yet." | **Check again** (secondary on paper). Pressed: working state "Checking…" (GE52, `aria-disabled`, keeps focus); one status read, and if still `QUEUED` / `PENDING` a **new** bounded poll (§10) starts; otherwise the new state shows | — |
| `confirmed` | `CircleCheck` (16, `conifer`) + GE53 "You're registered." | GE54 "Your seat is confirmed." | **Cancel registration** (quiet text button with a 16px `CircleX` in `ember`, DS §36.9 step one) | See cancel |
| `confirmed` → `cancelling-confirm` | GE55 "Cancel your registration?" (the line, same place) | GE56 "This gives up your seat. You can register again later if seats are available." | **Keep registration** GE57 (secondary on paper, **initial focus**), 8, **Cancel registration** GE58 (`ember` fill, `snow` 14/20 weight 600, 40 / 44 tall, radius 10). On N both are full width, Keep first | Escape = Keep |
| `cancelling` | Same question text | Same | Keep: `aria-disabled`; confirm: `LoaderCircle` + GE59 "Cancelling…", `aria-disabled`, cursor `progress` | One `DELETE`, then a status read (§9.4) |
| `review` | `Clock` + GE60 "Your registration is under review." | GE61 "Your seat is held while this is reviewed. Check back here for the result." | **Check status** (secondary on paper; working "Checking…") | **No polling**. Not cancellable |
| `waitlisted` (only when the backend reports `WAITLISTED`) | `Hourglass` + GE62 "You're on the waitlist." | GE63 "No seat is confirmed yet. Check back here for updates." | **Check status** | No polling, not cancellable. Never reached from `QUEUED` / `PENDING` |
| `rejected(FULL)` | GE64 "This event is full." | GE65 "There were no seats left, so your request wasn't accepted." | **Try again** (secondary on paper; a new join, same guard) and **Find other events** (quiet link) | — |
| `rejected(NOT_OPEN)` | GE66 "Registration hasn't opened yet." | GE67 "Check back later." | **Try again**, **Find other events** | — |
| `rejected(CLOSED)` | GE68 "Registration is closed." | GE69 "This event is no longer taking registrations." | **Find other events** only | — |
| `rejected(CANCELLED)` | GE36 "This event was cancelled." | GE70 "Registration is no longer possible." | **Find other events** only | — |
| `not-completed` | GE71 "We couldn't complete your registration." | GE72 "You're not registered. You can try again." | **Try again** (primary: it is the page's one filled action) | See `joining` |
| `unknown`, auto-recovery running | `LoaderCircle` + GE73 "Checking your status…" | — | None | One automatic status read **2 s** after the uncertain outcome (never a join) |
| `unknown`, after recovery fails or when reached without recovery | GE74 "We couldn't confirm your registration status." | GE75 "Your request may or may not have gone through. Check your status before trying again." plus, when the backend last said so, GE76 "Last known: {you were registered | your request was being processed | your registration was under review | you were on the waitlist}." (own `stone` line) | **Check status** (primary: the way forward). **No Register** | Working: "Checking…" |
| `status-unavailable` | GE77 "We couldn't load your registration status." | GE78 "Nothing was changed. Try again to see where you stand." | **Try again** (secondary on paper; re-runs the first read) | Working: "Trying again…" |
| `event-not-found` | §8.7 (whole page) | | | |

Notes:

- No state ever uses the words "failed", "error", "queue", "pending", "Redis", "stream", "service", or an HTTP code (§14.2).
- `unknown` and `status-unavailable` are deliberately neutral: no `ember`, no `CircleAlert`, no `role="alert"`. The one use of `role="alert"` in the panel is the cancel-not-applied line (§9.4), a direct consequence of a user action.
- Primary-action rule: at most one filled control is visible in the panel at a time (Register, or `not-completed` Try again, or `unknown` Check status).

### 9.3 Transitions (triggers)

```text
mount ──read──► not-registered | confirmed | processing(QUEUED,PENDING) | review | waitlisted
         │                                          └── read fails ──► status-unavailable
         └── 404 ──► event-not-found

not-registered ──Register──► joining ──202──────────────► processing
                                     ──200 {status}─────► the state of that status (confirmed, review, …)
                                     ──409 FULL/NOT_OPEN/CLOSED/CANCELLED──► rejected(reason)
                                     ──404──► event-not-found
                                     ──503, timeout, network, abort, other──► unknown ──auto read (2 s)──► mapped state | unknown (Check status)
processing ──poll: CONFIRMED──► confirmed         ──poll: REVIEW──► review      ──poll: WAITLISTED──► waitlisted
           ──poll: NOT_REGISTERED──► not-completed
           ──60 s budget spent──► processing-delayed ──Check again──► processing (new bounded poll) | mapped state
           ──reads keep failing (3 in a row)──► unknown (lastKnown = processing)
confirmed ──Cancel registration──► cancelling-confirm ──Cancel registration──► cancelling ──DELETE──► status read ──NOT_REGISTERED──► not-registered
                                                       └─ Keep / Escape ─► confirmed             └──CONFIRMED──► confirmed + "not cancelled" line
                                                                                                  └──read fails──► unknown (lastKnown = confirmed)
rejected / not-completed ──Try again──► joining
```

Rules reproduced from CD §3, restated as presentation requirements:

- **Only a response says `confirmed`.** A `202`, a timer, an elapsed delay, or a request outcome never produces "You're registered." (AC-18, AC-20).
- **One join in flight per `(subject, eventId)`**: a ref guard in the state holder plus `aria-disabled`; Enter-key repeat, double click, and a second panel instance all send nothing. A `200` on a repeated join is shown as the current state.
- **A join is never retried automatically.** After an uncertain outcome the next request is always a status read.
- **After `unknown`, Register / Try again (join) is not offered** until a status read succeeds.
- An abandoned visit (navigation mid-join) leaves the join to finish (D11); the next visit's first read decides. If the guard shows a join still in flight when the panel remounts, the panel renders `joining` until it settles.
- `401` is not a panel state: the existing authentication layer handles session expiry (FC §7).

### 9.4 Cancel (CD §3 cancel rules)

1. Offered only in `confirmed`. Step one **Cancel registration** → step two (focus to **Keep registration**).
2. **Cancel registration** (confirm) sends one `DELETE`. `204` proves nothing, so a status read always follows:
   - `NOT_REGISTERED` → `not-registered`; GE79 "Your registration was cancelled." (polite). Register is offered again; seats are the backend's business.
   - `CONFIRMED` → back to `confirmed` with, 12 above the step-one button, `role="alert"`: 16px `CircleAlert` `ember` + `ink` 14/20 weight 500 GE80 "Your registration wasn't cancelled. You're still registered."
   - `QUEUED` / `PENDING` / `REVIEW` / `WAITLISTED` → the matching state (the backend decides).
   - the `DELETE` or the read fails or times out → `unknown` with `lastKnown = confirmed`, copy GE81 in place of GE75's first sentence: "We couldn't confirm whether your registration was cancelled." (the rest of GE75 follows).
3. Escape or **Keep registration** restores `confirmed` and focuses **Cancel registration** (step one). While `cancelling`, Escape is ignored.

### 9.5 Focus management

- Mount and automatic transitions **never move focus**.
- A control that has focus is **never removed without focus moving**:
  - Register → `joining`: the same button stays (re-labelled) and keeps focus. When the state then changes and the button disappears, focus moves to the **status anchor** (the state's line), `preventScroll: true`. The same applies to Try again, Check again, Check status, Keep / confirm.
  - If the button remains (still `unknown`, still `processing-delayed`), focus stays on it.
  - `cancelling-confirm` → focus **Keep registration**; Keep / Escape → **Cancel registration**.
  - After a cancel resolves to `not-registered`, focus moves to the status anchor; after "not cancelled", to **Cancel registration**.
  - Focus is moved only when it was inside the panel at the time of the change. If the user moved elsewhere, nothing is moved.
- **Announce XOR move** (§9.6): when a focus move reads the new line itself, the live region stays silent for that change.
- Event-not-found moves focus to its `h1` only when it replaced a focused panel control; on a direct visit nothing is moved.

### 9.6 Live region (one, polite, atomic, change-only)

One visually hidden `span role="status"` inside the panel, **empty at mount**, never `aria-live="assertive"`. Written text:

| Situation | Written |
|---|---|
| First read resolves within 500 ms | Nothing |
| `checking` lasts 500 ms | GE42 "Checking your registration…" |
| …then resolves | The resolved state's line (as the table) |
| Register pressed | GE45 |
| `joining` → `processing` | GE47 + " " + GE48's first sentence ("You're not registered yet.") |
| → `confirmed` (any path) | GE53 |
| → `processing-delayed` | GE50 |
| → `review` / `waitlisted` | GE60 / GE62 |
| → `rejected(r)` / `not-completed` / `unknown` / `status-unavailable` | That state's line |
| `cancelling` → `not-registered` | GE79 |
| Check status / Check again / Try again pressed and the state is unchanged | GE82 "No change yet." for `processing*`, GE83 "We still couldn't confirm your status." for `unknown` / `status-unavailable` (user-initiated, so re-announced every time) |
| Same state as last written in this mount | Nothing |

Polling reads themselves announce nothing. Moves of focus take precedence (§9.5).

---

## 10. Polling UX

Applies only while the state is `processing` on `/events/:eventId`. There is no polling anywhere else (list, My events, other routes).

| Rule | Specification |
|---|---|
| Endpoint | `GET /api/group-events/{id}/registrations/me` (the only way to see the outcome; CD §3) |
| Schedule | First read 1.0 s after entering `processing`; then waits of 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5 s, then 5.0 s repeated. One in-flight read at a time; the next wait starts when the previous read settles |
| Budget | 60 s of **visible** time per poll run. A final read is made when the budget ends; if it is still `QUEUED` / `PENDING` the state becomes `processing-delayed`. A run is restarted only by **Check again** (user action), never automatically |
| Per-read limit | 10 s; a timeout counts as a transient failure |
| Transient failures | Retried on the normal schedule inside the budget. **3 consecutive failures** end the run in `unknown` (`lastKnown = processing`), never in a failure state |
| Hidden tab | The loop pauses (timer and any waiting) on `visibilitychange` to hidden and **does not count the hidden time**; on visible it makes one immediate read, then continues with the remaining budget |
| Single loop | One loop per `(subject, eventId)`, owned by the state holder (D9). A second panel instance, a remount, or a re-render never starts another |
| Stop conditions | Unmount, route change, sign-out, a terminal state, `unknown`, tab hidden (pause), or budget end. Each read carries an `AbortSignal`; stopping aborts the in-flight read and clears the timer, so **no request is sent after navigation** (AC-22) |
| Resume | Returning to the detail route runs the recovery read (CD §3); `QUEUED` / `PENDING` starts a fresh budget |
| Visual | No progress bar, countdown, percentage, elapsed time, or step list. The line and the `Clock` do not change between reads. Under reduced motion the `LoaderCircle` in `joining` / "Checking…" is static; `Clock` never animates |
| Review / waitlisted | Not polled: **Check status** is the only way to refresh |

---

## 11. My Events (`/events/mine`)

### 11.1 Composition

Title block (GE84 `h1` "My events"; support GE85 "Events you've opened or joined during this session, with your current registration for each.") → dev label → in-page nav (§3.3) → caption GE86 (`stone` 14/20, max-width 640: "Registrations made elsewhere or in an earlier session can't be listed yet. Events you're not registered for aren't shown.") → **Check all again** (quiet text button with `RotateCw`, end of the caption row on ≥768, below it on N) → rows.

The caption is always present in this mode (D8): the limitation is stated, not hidden. When a real `listMyEvents` exists the caption and the session list go away; not designed here.

### 11.2 Data

- Ids: the session list (§4.5). With zero ids the page goes straight to **empty**.
- Reads: one `GET .../registrations/me` per id on mount, **at most 3 concurrent**, in list order; no polling; aborted on unmount; **Check all again** re-reads every id once (same concurrency); a row whose read failed offers no per-row button (the row link opens the detail where **Check status** lives).
- Facts per row: `getEvent(id)` (fixtures: real-shaped samples; production: unavailable, no request).
- A row is shown when its state is `confirmed`, `processing`, `review`, `waitlisted`, or the read failed (`unknown`). A `NOT_REGISTERED` row is not shown (D14). A `404` row is removed from the list and from storage.
- Rows keep the session order (most recently touched first). They are not re-sorted by date.

### 11.3 Row

Same geometry as §7.3 (one `a` per row, 013 logbook rules) with these differences: the date column is shown only when facts exist (otherwise the column collapses and the title starts at the row's start); the **State** slot is the primary content of col 3 and is always present:

| State | Words (GE87–GE91) | Icon |
|---|---|---|
| `confirmed` | Registered | `CircleCheck` `conifer` |
| `processing` | Being processed | `Clock` `stone` |
| `review` | Under review | `Clock` `stone` |
| `waitlisted` | On the waitlist | `Hourglass` `stone` |
| read failed | Status unavailable (GE91) | none; `stone` text |

Title without facts: GE28 "Group event" + GE29 reference. The trail line and seats line follow §7.3 when facts exist; nothing is invented when they do not. Accessible name: "{title}, {state}[, {long date}]". The row opens the detail with router state `from: "mine"`.

### 11.4 States

| State | Composition |
|---|---|
| Loading | Skeleton rows (one per stored id, max 5), `aria-busy`, hidden status GE92 "Checking your registrations…"; the caption and controls are real |
| Ready | Rows |
| Partly checked | Ready plus, 16 above the rows, `stone` 14/20 GE93 "Some registrations couldn't be checked." and **Check all again**. Rows that failed read "Status unavailable". Never "no events" |
| Empty | Shown only when **every** read succeeded and none is active, or there are no stored ids: `h2` GE94 "No registrations to show." (`ink` 22/28 weight 600, `tabindex="-1"`), GE95 `stone` 16/24 "Register for an event and it will appear here.", 24, **Find events** (primary, `Link` to `/events`; the page's only filled action) |
| Every read failed | `h2` GE96 "Your registrations couldn't be checked." + **Try again** (secondary on paper). Never the empty state |

---

## 12. Screen-Level State Index

| Situation | Screen | Result |
|---|---|---|
| Production, no read API | List | Unavailable column (§7.5) |
| Production, no read API | Detail | Facts unavailable (§8.6); panel works |
| Production, no read API | My events | Session list (§11) |
| Fixtures active | All | Dev label (§4.4); registration still real |
| Fixtures flag on, no ids | All | Production behavior; label says "No sample event ids configured." |
| Adapter transient failure | List / Detail facts | GE22 / GE31 + Try again |
| First status read fails | Panel | `status-unavailable` |
| Join / cancel outcome uncertain | Panel | `unknown` |
| `404 EVENT_NOT_FOUND` or non-UUID id | Detail | Event-not-found (§8.7) |
| `409` on join | Panel | `rejected(reason)` |
| `401` | Any | Existing session handling |
| Trail lookup `404` / failure | List row, detail, My events row | "Trail unavailable" / line omitted |
| No stored ids | My events | Empty |

**Contract gaps** (do not solve in the UI; CD §4): no list, detail, or my-events read; no registration-window times; no reason for a failed queued registration; no way to cancel a `QUEUED` admission; no production routing/CORS; a queued request whose background processing throws can stay `QUEUED` indefinitely (the UI then reaches `processing-delayed` after every **Check again**, never failure).

---

## 13. Responsive Summary

| Element | XL / L / M | S | T | N |
|---|---|---|---|---|
| Sheet | §6 (cap 1600; detail 1440) | same | same | radius 20, padding 20 (16 below 360) |
| List row | date 128 / title / seats+state | date 112, gap 16 | date 112 | stacked, §7.3 |
| Controls row | one line | one line | two lines | stacked, full width |
| Detail layout | two columns, panel 400 sticky | panel 360 | one column, panel ≤ 560 after the header | one column, panel full width |
| Register button | 48 tall | 48 | 44 | 44, full width |
| Cancel confirm | inline row | inline row | inline row | full-width buttons, Keep first |
| Back row | 44 tall | 44 | 44 | 44 |

Coarse pointer at any width: every control 44 tall, icon actions 44, no hover dependence (every action is visible text; hover only adds underline / fill). Nothing is hidden on N. No horizontal scrolling down to 320; labels wrap, names clamp to 2 lines or break with `overflow-wrap: anywhere`. Reserved status-area height prevents the panel from jumping between states.

---

## 14. Accessibility, Motion, and Wording

### 14.1 Accessibility

- **Semantics.** Rows are links; filters are native (`input type="search"`, `fieldset` radios, `select`); the registration controls are `button`s except Find / Back (links). Every field has a visible label. `h1` per page; `h2` for panel, About, state headings. Document titles: "Group events", "My events", "{event title or Group event}" (with `useDocumentTitle`).
- **Keyboard.** Tab order = header → in-page nav → controls → rows (list); header → Back row → facts and View trail → panel controls → About (detail, panel before About by DOM, matching reading order at every width). Escape clears search and cancels the cancel confirmation (not while cancelling). No keyboard traps; no tab stops added by sticky positioning.
- **Focus.** DS §18 ring (inset not required: no clipping ancestor; panel and sheet have no `overflow: hidden`). Headings used as focus targets have `tabindex="-1"` and no ring.
- **Contrast.** Only approved pairs: `ink` on `paper` / `snow` (≥16), `stone` on `paper` 5.92 and on `snow` ≥ 6, `snow` on `conifer` 8.05, `snow` on `ember` 4.8 (14px weight 600), `snow` on `ink`. `ember` is an icon colour only (never text on `paper` / `snow`). `conifer` `CircleCheck` is graphics only. State is never colour-only: every state has a word.
- **Live regions.** One in the panel (§9.6), one count line on the list (§7.4), one polite status in My events for the load result ("N registrations" once, change-only). No `role="alert"` except the cancel-not-applied line.
- **Screen readers.** Decorative icons `aria-hidden`; row names via real text nodes; the dev label is plain text read in order.
- **Forced colours.** Rules `CanvasText`; the chosen pill `Highlight` / `HighlightText`; focus by the transparent outline.

### 14.2 Wording constraints (all screens)

Never display: HTTP codes, `code` values (`FULL`, `NOT_OPEN`, `SEAT_COUNTER_NOT_READY`, `REDIS_ADMISSION_UNAVAILABLE`), "Redis", "queue", "queued", "stream", "admission", "pending", "service", "backend", "503", "timeout", "exception". Never use "failed" / "error" for `unknown` or `processing-delayed`. Never "waitlist" except in the `waitlisted` state and its row word.

### 14.3 No presence, no pressure

Seats are "N of M seats taken". Never: "left", "only", "hurry", "filling fast", "popular", "last chance", "people", "joined", "going", "attending", "live", "right now", "active", countdown timers, urgency colours, or progress meters for seats.

### 14.4 Motion

Calm and minimal (DS §20). State changes in the panel are instant, except an opacity 0 → 1 over `--duration-fast` on the status area's text (no translation); the cancel confirmation appears with opacity only. Spinners: `LoaderCircle` rotates only in `joining`, "Checking…", and "Trying again…". `prefers-reduced-motion: reduce`: no fade, spinners static beside their words, instant scroll. Nothing moves by itself; nothing lasts longer than the polling budget; no Pause control is needed (no autonomous decorative motion).

---

## 15. Copy Deck

| Id | Text |
|---|---|
| GE1 | Events (header link and Menu row) |
| GE2 | Group events (list `h1`) |
| GE3 | Scheduled outings with a limited number of seats. |
| GE5 | All events / My events (in-page nav; `aria-label` "Events") |
| GE6 | Search events |
| GE7 | Status (legend) |
| GE8 | Open / Cancelled / Completed / All |
| GE9 | Sort by |
| GE10 / GE11 | Soonest first / Latest first |
| GE12 | {N} events / 1 event |
| GE13 | No events match your search. (with **Clear search** or **Show all events**) |
| GE15 | Showing the first 50 of {N} events. Search to narrow the list. |
| GE16 | {taken} of {capacity} seats taken |
| GE17 / GE18 | Cancelled / Completed (row status) |
| GE19 | Dev label (fixture module only): "Development sample data. These event details are samples. Registration status still comes from the real service." Variant: "Development sample data is on, but no sample event ids are configured." |
| GE20 | Event listings aren't available yet. |
| GE21 | You can still open an event from a link and register there. Events you open or join this session appear under My events. |
| GE22 | Events couldn't be loaded. |
| GE23 / GE24 | Try again / Trying again… |
| GE25 / GE26 | No events yet. / Check back later for new group events. |
| GE27 | Back to events / Back to my events |
| GE28 | Group event |
| GE29 | Event reference {8 characters} |
| GE30 | Details for this event can't be shown yet. You can still register or check your registration below. |
| GE31 | Event details couldn't be loaded. |
| GE32 | When / Trail / Seats (`dt`) |
| GE33 | View trail |
| GE34 | Trail unavailable |
| GE35 | About this event |
| GE36 | This event was cancelled. |
| GE37 | This event has ended. |
| GE38 / GE38b | This event isn't available. / It may have been removed, or the link may be wrong. |
| GE40 | Registration |
| GE41 | Loading events… (hidden) |
| GE42 | Checking your registration… (hidden until 500 ms) |
| GE43 | You're not registered for this event. |
| GE44 | All listed seats are taken. We'll tell you if registering isn't possible. |
| — | Register for this event (button) / Find other events (link) / Find events |
| GE45 / GE46 | Sending your request… / Registering… |
| GE47 | Your request is being processed. |
| GE48 | You're not registered yet. This page updates when the result is ready. |
| GE49 | You'll be able to cancel once you're registered. |
| GE50 / GE51 | Still processing. This is taking longer than usual. / Your request hasn't failed, and you aren't registered yet. |
| GE52 | Checking… |
| GE53 / GE54 | You're registered. / Your seat is confirmed. |
| GE55 / GE56 | Cancel your registration? / This gives up your seat. You can register again later if seats are available. |
| GE57 / GE58 / GE59 | Keep registration / Cancel registration / Cancelling… |
| GE60 / GE61 | Your registration is under review. / Your seat is held while this is reviewed. Check back here for the result. |
| GE62 / GE63 | You're on the waitlist. / No seat is confirmed yet. Check back here for updates. |
| GE64 / GE65 | This event is full. / There were no seats left, so your request wasn't accepted. |
| GE66 / GE67 | Registration hasn't opened yet. / Check back later. |
| GE68 / GE69 | Registration is closed. / This event is no longer taking registrations. |
| GE70 | Registration is no longer possible. |
| GE71 / GE72 | We couldn't complete your registration. / You're not registered. You can try again. |
| GE73 | Checking your status… |
| GE74 / GE75 | We couldn't confirm your registration status. / Your request may or may not have gone through. Check your status before trying again. |
| GE76 | Last known: you were registered. / …your request was being processed. / …your registration was under review. / …you were on the waitlist. |
| GE77 / GE78 | We couldn't load your registration status. / Nothing was changed. Try again to see where you stand. |
| GE79 | Your registration was cancelled. (polite) |
| GE80 | Your registration wasn't cancelled. You're still registered. |
| GE81 | We couldn't confirm whether your registration was cancelled. |
| GE82 / GE83 | No change yet. / We still couldn't confirm your status. (polite) |
| GE84 / GE85 | My events / Events you've opened or joined during this session, with your current registration for each. |
| GE86 | Registrations made elsewhere or in an earlier session can't be listed yet. Events you're not registered for aren't shown. |
| GE87–GE91 | Registered / Being processed / Under review / On the waitlist / Status unavailable |
| GE92 | Checking your registrations… (hidden) |
| GE93 | Some registrations couldn't be checked. |
| GE94 / GE95 | No registrations to show. / Register for an event and it will appear here. |
| GE96 | Your registrations couldn't be checked. |
| — | Check all again / Check status / Check again / Clear search / Show all events |

---

## 16. Acceptance Criteria

**Scope and navigation**

| Id | Criterion |
|---|---|
| AC-1 | **Events** appears after **Plans** and before **Gear** in `TripHeader` and `HomeHeader` (row and Menu), only when signed in; `/` shows no Events link. TripHeader marks it `aria-current="page"` on `/events` only |
| AC-2 | `/events`, `/events/mine`, `/events/:eventId` are protected; signed out → gate, and sign-in returns to the same path. `/events/mine` is never treated as an event id |
| AC-3 | **No create UI.** No screen, button, form, route, or link creates, hosts, edits, publishes, cancels (as organizer), or administers an event. Across every flow the network log contains no `POST /api/group-events`; only `POST .../registrations`, `GET .../registrations/me`, `DELETE .../registrations` (plus trail reads) |

**Data honesty**

| Id | Criterion |
|---|---|
| AC-4 | **Production build, no flag:** `/events` shows the limited state (GE20, GE21), no list, no counts, no controls, no error alert, no Try again; it is never an empty list or "0 events" |
| AC-5 | In that build `/events/<real id>` shows `h1` "Group event", the reference, and GE30; the registration panel works end to end |
| AC-6 | **No fabricated data in a production build:** `npm run build` output contains no chunk, string, or id from the fixture module (the dev label text, "Sample event:", the fixture env names); `vite preview` with the flag set shows the production behavior |
| AC-7 | Fixtures run only with `DEV` and `VITE_GROUP_EVENTS_FIXTURES=true`; then every Events screen shows the dev label (GE19) and every fixture title begins "Sample event:" |
| AC-8 | With fixtures on, join, status, and cancel are sent to the real endpoints with the real event id; no registration state ever comes from a fixture |
| AC-9 | A malformed id renders event-not-found with **no request**; `404 EVENT_NOT_FOUND` from any call renders event-not-found and removes the id from the session list |

**Session list and My events**

| Id | Criterion |
|---|---|
| AC-10 | Session storage holds only `{ v, owner, ids }` (≤ 20 uuid strings): no token, no status, no title. It is removed on sign-out and session expiry, discarded for another owner |
| AC-11 | An id is recorded when Register is pressed or a first status read returns anything but `404`; not when the first read failed |
| AC-12 | My events lists stored ids, re-reading each from the backend (≤ 3 concurrent, once on mount, no polling); it omits `NOT_REGISTERED`, never omits an unreadable row (shows "Status unavailable"), and states its limitation (GE86). Empty shows only when every read succeeded and none is active |
| AC-13 | Event list rows send no registration request; a state shows only from a snapshot ≤ 5 min old and only for active states |

**Registration**

| Id | Criterion |
|---|---|
| AC-14 | Register is not rendered while the first read is pending, failed, or `unknown`; it appears only after a read succeeded with no active registration (D10) |
| AC-15 | **Duplicate-submit guard:** double click, Enter-key repeat, and a second panel instance produce exactly one `POST`; the button is `aria-disabled` and keeps focus while in flight |
| AC-16 | `202` → `processing` ("Your request is being processed."); the UI never says "registered" for it |
| AC-17 | `200` on join shows the state the body says (confirmed, review, …) |
| AC-18 | **No optimistic confirmation:** with the status response delayed or held, "You're registered." never appears; it appears only after a response whose status is `CONFIRMED` |
| AC-19 | `409` `FULL` / `NOT_OPEN` / `CLOSED` / `CANCELLED` show exactly GE64–GE70 with the specified controls; Try again appears only for FULL and NOT_OPEN |
| AC-20 | Polling follows §10: schedule, 60 s visible budget, final read, then `processing-delayed` with **Check again** (never an error); 3 consecutive read failures end in `unknown` |
| AC-21 | Polling pauses while the tab is hidden (hidden time not counted) and resumes with one immediate read; one loop per event |
| AC-22 | **Polling stops on navigation:** after leaving the detail route, sign-out, or unmount, zero further status requests are sent; the in-flight read is aborted |
| AC-23 | **Recovery after refresh:** reloading during `processing`, `confirmed`, `review`, or `waitlisted` shows the real state from one status read and resumes polling when `QUEUED` / `PENDING` |
| AC-24 | **503 / timeout / network on join** (both 503 codes included) → `unknown`: wording GE74/GE75, never failure wording, never success, never "not registered"; one automatic status read after 2 s; no automatic second `POST`; Register hidden until a read succeeds |
| AC-25 | A failed first read → `status-unavailable` (GE77/GE78) with Try again; nothing is offered to register |
| AC-26 | After polling a `QUEUED` request, `NOT_REGISTERED` → `not-completed` (GE71/GE72), neutral, with **Try again** |
| AC-27 | `QUEUED` / `PENDING` are never labelled waitlist, queue, or position; "waitlist" appears only for backend `WAITLISTED`; `review` and `waitlisted` are not polled and show **Check status** |
| AC-28 | **Cancel:** offered only in `confirmed`; two steps (Keep focused first); exactly one `DELETE`; a status read decides the result; a lone `204` never displays "cancelled"; still `CONFIRMED` shows GE80; read failure → `unknown` with GE81 |
| AC-29 | Facts `CANCELLED` / `COMPLETED` replace Register with GE36 / GE37 and **Find other events**; seats, "full", and time never remove Register by themselves |
| AC-30 | The panel renders and works while facts are loading, failed, or unavailable |

**Presentation**

| Id | Criterion |
|---|---|
| AC-31 | No user-facing text contains HTTP codes, `code` values, or the words in §14.2; no "failed" for `unknown` / delayed |
| AC-32 | Seats read "N of M seats taken"; nothing in §14.3 appears; an invalid number is omitted, never "0" |
| AC-33 | Discovery: search filters titles instantly with no request; status options show only present statuses; sort works; ≤ 50 rows with GE15; counts are singular-correct |
| AC-34 | Loading, ready, unavailable, failed, empty, and no-match are visually and textually distinct; unavailable is never empty and never an error |
| AC-35 | The panel's status area keeps its reserved height; no layout jump between states at 1440×900 and 390 |

**Accessibility and responsive**

| Id | Criterion |
|---|---|
| AC-36 | Keyboard-only: header → list → detail → register → cancel works; focus order per §14.1; focus is never lost when a control is removed (§9.5) |
| AC-37 | One polite `role="status"` in the panel, empty at mount, change-only; focus moves **or** text is announced, not both; no `role="alert"` other than GE80 |
| AC-38 | Reduced motion: spinners static, no fade, instant scroll; functionality identical |
| AC-39 | Works at 1920×1080, 1440×900, 1366×768, 1024×768, 768, 390, and 320 with no horizontal scroll; touch targets ≥ 44 on N and coarse pointers; panel before About on N and T |
| AC-40 | Contrast pairs per §14.1; no meaning by colour alone |
| AC-41 | `401` is handled by the existing session layer; the panel shows no registration message for it |
| AC-42 | `npm run build` and `npm run lint` pass; no new dependency; no change to other features' behavior |

### 16.1 Lead requirements → criteria

| Requirement from the lead | Criteria |
|---|---|
| No create UI | AC-3 |
| No fabricated data in a production build | AC-4, AC-5, AC-6 |
| Fixtures labelled, dev-only, never reach registration | AC-7, AC-8 |
| No optimistic confirmation | AC-16, AC-18 |
| Duplicate-submit guard | AC-15 |
| Recovery after refresh | AC-23 |
| 503 / timeout never failure or success | AC-24, AC-25 |
| Polling bounded and stops on navigation | AC-20, AC-21, AC-22 |
| Registration works from an id alone | AC-5, AC-30 |
| My Events from session ids, honest | AC-10–AC-13 |
| Cancel rules | AC-28 |
| No waitlist from queue states | AC-27 |

---

## 17. Reused Primitives (shadcn / existing)

Reuse `TripShell`, `TripHeader`, `TripRetryButton`, the announcer pattern (`useTripAnnouncer` for the list count), `trailDetailQueryOptions`, `trailDetailLocation`, F9 trail formatters, `isSyntheticTrailSource`, `useDocumentTitle`, `useMediaQuery`. shadcn `Button` is acceptable for the controls only if the §6 recipes are matched; the sheet, rows, panel, and pills are custom compositions. No new visual language, no new dependency (AC-42).

## 18. Out of Scope

Creating, hosting, editing, publishing, or administering events; organizer tools; waitlist business logic or queue positions; notifications, email, or reminders; calendar integration or "add to calendar"; sharing or invitations; payments, tickets, or prices; participant lists, avatars of other people, chat, ratings, comments; maps, routes, or weather on an event; geolocation or distance to the event; auto-refresh of the event list; event images; a "my registrations" read beyond the session list; the registration window; any change to Plans, Gear, Memories, Discover, or the planner.

## 19. Backend Dependencies

All gaps are listed in **`docs/features/015-group-events-api-contract.md` §4** and are not worked around by the frontend: the three missing read APIs (event list, event detail, my events); `registrationOpensAt` / `registrationClosesAt`; a failure reason for a queued registration; a release path for a `QUEUED` admission; production routing / CORS for `/api/group-events/**`. Until they exist the product behaves as specified in §4.3, §11, and §12. The frontend's own changes (not the backend's): a dev proxy rule `/api/group-events/**` → `http://localhost:8084`.

## 20. Frontend Touchpoints (for the implementer; not code)

New `src/features/events/` (adapters incl. the dynamically imported fixtures, registration request layer and state holder, session list, hooks, components, `events.css`); lazy route chunks; `routes.tsx` (static `mine` before `:eventId`); `TripHeader`, `HomeHeader` (Events link and Menu row); `returnDestination.ts`; a session boundary in `AppProviders`; `.env.example` (`VITE_GROUP_EVENTS_FIXTURES`, `VITE_GROUP_EVENTS_FIXTURE_IDS`); `vite.config.ts` proxy. Dependency direction: `events` → `trails`, `auth`, `services`, layout, `lib`; nothing imports `events`. Documentation follow-ups (lead): `FRONTEND_CONTEXT.md` (routes, feature table, header, session key, architecture) and, if desired, DS additions for the registration panel and the event row.

---

## 21. Conflicts and Open Questions (for the lead)

**Conflicts (not resolved here)**

1. `docs/FRONTEND_CONTEXT.md` still says "FEATURE-014 is the final product feature; there is no FEATURE-015; the freeze is active" (header line and §9). `CLAUDE.md`, PRD §21–§23, and §26 now say FEATURE-015 is open. FRONTEND_CONTEXT needs updating by the lead.
2. PRD §26 says "an explicit limited experience" for missing read APIs but does not mention a **My events** route or the session-id list. The lead's decision (D8) adds both; PRD §26 / §14 could note `/events/mine` (PRD §14 already lists Events).
3. CD §3 offers Register again only after `unknown` is resolved; this spec extends the same rule to a failed **first** read (D10). In production, if the status endpoint is down, users cannot register (consistent with fail-closed admission). Confirm.

**Open questions**

- How does a production user obtain an event id (no list API)? Assumed: links shared outside the product. No id-entry field is designed.
- Should **Check again** limit repeated cycles for a request stuck `QUEUED` (CD §4 observed gap)? Currently unlimited, user-driven.
- My events omits not-registered events; confirm that is preferred to listing every opened event with "Not registered".
- Time zone: events show in the viewer's local zone with a zone abbreviation; the event's own zone is unknown.

---

## 22. Stage 2 changes (frontend integration, 2026-11-29)

The backend gained three read endpoints and two additive registration changes. Everything above that says "no read API", "unavailable in production", or "the registration window is not available" is superseded by this section; everything else (registration panel, polling, duplicate-submit guard, recovery, cancel, session list binding, focus and live-region rules) is unchanged.

**Reads (adapter, `adapters/apiEventReads.ts`).** The production adapter calls `GET /api/group-events` (`page`, `size` 20, `scope=upcoming|past`, optional `status`), `GET /api/group-events/{id}` and `GET /api/group-events/registrations/me` (`page`, `size`, `scope`) through `authenticatedApiRequest()`. Pages are `{ items, page, size, totalItems, totalPages }`. Every failure (5xx, timeout, network, 401, 403, a body that is not a page) is `EventReadsFailed`: an error state with Try again, never an empty list, never fixtures. Only `404 EVENT_NOT_FOUND` on one event is `EventNotFound` (the not-available page); a 404 without that code is a failed read. `EventReadsUnavailable` now comes only from the development fixtures (no sample ids configured; `listMyEvents`). Fixtures are still `DEV && VITE_GROUP_EVENTS_FIXTURES=true`, dynamically imported, absent from a production build.

**Event facts.** `seatsTaken` is now `registeredCount`, the persisted count of confirmed registrations, eventually consistent. Wording is "N of M registered" (GE16), never seats left, and the detail page adds "This count can be a little behind." GE44 becomes "This event may be full. You can still try to register, and we'll tell you if it isn't possible." (shown when `registeredCount >= capacity`; Register is never removed for it). The detail page shows the registration window as information ("Opens …" / "Closes …", viewer's zone) and never uses it, or the client clock, to disable Register. Event `CANCELLED` / `COMPLETED` still replaces Register with the neutral line (D12).

**Discovery.** Real paging: **Show more events** appends the next page (de-duplicated by id); focus moves to the first added row; a failed next page keeps what is loaded and offers Try again for that page. Server-side filters: **Show** Upcoming (default) / Past, and **Status** All (default) / Open / Cancelled / Completed (always offered; the default is All, not Open). The Sort control is removed: the server orders upcoming by start ascending and past by start descending. The text search stays client-side over the loaded events only and says so ("Searches the events loaded below, not the whole list."; "N of M loaded events match"; a no-match with more pages says to show more). The 50-row cap and GE15 are removed; the count line is the server total ("Showing 20 of 45 events") or the full count. A list that fails on revisit with cached pages shows them with "Events couldn't be refreshed…" and Try again.

**My events.** Backed by `registrations/me` (Upcoming / Past, paged, **Show more registrations**). Persisted rows show registered, being processed, under review, on the waitlist, and, new, "Registration cancelled" and "Not completed" (neutral words); an event with several records shows the active one. A queued admission is not persisted, so the session list is merged in: session ids that the loaded persisted pages do not already show are read once through the status read (3 concurrent, at most 20, never repeated for an id already read in the run), and shown at the top: `QUEUED` / `PENDING` in Upcoming; other active states placed Upcoming or Past by the event's facts (not placed while those load); a failed read as "Status unavailable" in Upcoming (never hidden); not-registered and `404` not shown. The persisted record wins. **Check all again** re-reads the list and the session ids. A failed list read is "Your registrations couldn't be loaded." with Try again (no silent fallback to the session ids). Where the adapter cannot list registrations (fixtures only) the page is the session list alone, with the old caption and no scope control.

**Registration additions.** `GET .../registrations/me` may answer `{ status: "FAILED", reason }`: `FULL`, `NOT_OPEN`, `CLOSED`, `CANCELLED` show the existing `rejected(reason)` copy (GE64–GE70); `EVENT_NOT_FOUND`, `PROCESSING_FAILED` and any unknown reason show the `not-completed` copy (GE71/GE72, Try again). It is terminal wherever it is read (first read, poll, recovery, user read), stops polling, drops the snapshot, and a status that is not a `FAILED` join answer is still uncertain. A `503` join is uncertain whatever its `outcome` (`UNKNOWN` | `NOT_EXECUTED`); the outcome is parsed for tests and never shown. `409 FULL|NOT_OPEN|CLOSED|CANCELLED` is unchanged. No new copy.
