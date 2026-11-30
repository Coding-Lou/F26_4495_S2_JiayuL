# FEATURE-015 Group Events: Backend API Contract Inventory

Source: `activity-service` on branch `Dev_activity-service` (inspected 2026-11-29 at commit `42bedf7` with `git show`; that branch is not merged into `Dev_Frontend`). Amended on `Dev_Capstone_Final` for registration correctness (stage 1): admission eligibility, the `FAILED` status with `reason`, and the join `outcome` property; design in `docs/features/015-registration-reliability.md`. Amended again on `Dev_Capstone_Final` for product completeness (stage 2): the read APIs (list, detail, my registrations), admin-only create, and admin cancel; design in `docs/features/015-read-api-and-authorization.md`. Package `com.jay.outdoor.activity`. Service port 8084. This inventory is the authoritative frontend contract for Group Events. When the backend branch changes, re-inspect and update this file.

## 1. Authentication and routing

- Every endpoint requires a Keycloak bearer token (`anyRequest().authenticated()`; only `/actuator/health*` and `/actuator/prometheus` are open). The owner is the token `sub`; it is never sent in a body or URL.
- **Roles (stage 2).** `POST /api/group-events` (create) and `POST /api/group-events/{eventId}/cancel` require the Keycloak **realm role** `event-admin` (token claim `realm_access.roles`; property `activity.security.admin-role`, env `ACTIVITY_ADMIN_ROLE`). Every other endpoint needs only a valid token. No or invalid token is `401`; a valid token without the role is `403` (below). The realm role must exist and be assigned in Keycloak (see `015-read-api-and-authorization.md`).
- Browser path: the Vite dev proxy has no `/api/group-events/**` rule yet. The frontend adds `/api/group-events/**` → `http://localhost:8084` (frontend config only). There is no gateway and no CORS on activity-service, so production routing is an open deployment item (same class as Memories and Plans).
- Errors use Spring `ProblemDetail` with a custom `code` property (`application/problem+json`), `instance`, `detail`. A malformed `eventId` path value is rejected by Spring with its default `400` (no `code`).

## 2. Endpoints consumed

| Method | Path | Success | Meaning |
|---|---|---|---|
| POST | `/api/group-events/{eventId}/registrations` | `202` `{ status: "QUEUED", registration: null }` or `200` `{ status, registration }` | Join. No body. `202` = admitted to the processing queue, **not** registered. `200` = an active registration already exists (the current state is returned). A cancelled, closed, completed or not-yet-open event, a full event and an unknown event are refused at once (`409` / `404`) and change nothing |
| GET | `/api/group-events/{eventId}/registrations/me` | `200` `{ status, registration }` | The caller's authoritative registration state for one event |
| DELETE | `/api/group-events/{eventId}/registrations` | `204` always | Cancel the caller's registration. Idempotent: `204` even when nothing was cancelled. Only a `CONFIRMED` registration is cancelled; a `QUEUED` admission is not affected |

### Read endpoints (stage 2; authenticated, any valid token)

| Method | Path | Success | Meaning |
|---|---|---|---|
| GET | `/api/group-events` | `200` `EventPage<GroupEventSummary>` | Event list. Query `page` (default 0, `>= 0`), `size` (default 20, `1..50`), `scope` = `upcoming` (default) \| `past` \| `all`, `status` = `OPEN` \| `CANCELLED` \| `COMPLETED` (absent = every status) |
| GET | `/api/group-events/{eventId}` | `200` `GroupEventDetail` | One event (same fields as the summary). Full, closed, cancelled and completed events are `200`; unknown id `404 EVENT_NOT_FOUND` |
| GET | `/api/group-events/registrations/me` | `200` `EventPage<MyEventRegistration>` | The caller's persisted registrations. Query `page`, `size`, `scope` as above (no `status`) |

Admin endpoints (realm role `event-admin`):

| Method | Path | Success | Meaning |
|---|---|---|---|
| POST | `/api/group-events` | `201` `GroupEventResponse` | Create (unchanged body and validation); the organizer recorded is the admin's `sub` |
| POST | `/api/group-events/{eventId}/cancel` | `204`, empty body | Set the event `CANCELLED`. Idempotent (`204` also when already `CANCELLED`); `404 EVENT_NOT_FOUND`; `409 CLOSED` when the event is `COMPLETED`. Existing registrations are **not** changed |

```text
EventPage<T>        { items: T[], page, size, totalItems, totalPages }        (same shape as memory-service / plan-service)
GroupEventSummary   { id, trailId, title, description (nullable), capacity, registeredCount, startsAt, endsAt,
GroupEventDetail      registrationOpensAt, registrationClosesAt, status: OPEN | CANCELLED | COMPLETED, createdAt }
MyEventRegistration { registrationId, eventId, eventTitle, eventStartsAt, eventEndsAt,
                      eventStatus: OPEN | CANCELLED | COMPLETED,
                      registrationStatus: CONFIRMED | PENDING | REVIEW | WAITLISTED | CANCELLED | FAILED,
                      registeredAt }
```

- `registeredCount` is the persisted `seats_taken` (confirmed seats); it is not the Redis counter and includes no queued admissions. Neither event shape carries any participant information or the organizer's identity.
- `scope` is applied to the event's end: `upcoming` = `endsAt >= now` (an event ending exactly now is still upcoming), `past` = `endsAt < now`, `all` = no filter. `now` is the server clock. For the registrations list the scope is applied to the registration's event.
- Order (total, deterministic): events `upcoming` / `all` by `startsAt ASC, id ASC`, `past` by `startsAt DESC, id ASC`. Registrations `upcoming` / `all` by event `startsAt ASC`, `past` by event `startsAt DESC`, then registration `createdAt DESC`, then registration id ASC. A user with several rows for one event (for example `FAILED`, then `CONFIRMED`) gets all of them; the newest registration comes first. The client picks the active one.
- `registeredAt` is the registration row's `created_at`. `registrations/me` lists only persisted rows of the token's `sub` (never a parameter; unknown parameters such as `subject` are ignored). A request that is only admitted in Redis (`QUEUED`) has no row yet and is not listed; use the status endpoint for it.
- Invalid `page`, `size`, `scope` or `status` (including non-numeric, blank, wrong case, out of range) is `400 VALIDATION_ERROR` with `errors[]` of `{ field, message }` (all invalid fields at once); nothing is clamped. `scope` is lower case, `status` upper case. A malformed `eventId` is Spring's plain `400` (no `code`), as for the other endpoints.
- `GET /api/group-events/registrations/me` is a literal path and is not read as an event id.

### Response shapes

```text
MyRegistrationStatusResponse { status: CONFIRMED | PENDING | QUEUED | REVIEW | WAITLISTED | NOT_REGISTERED | FAILED,
                               registration: EventRegistrationResponse | null,
                               reason?: CANCELLED | NOT_OPEN | CLOSED | FULL | EVENT_NOT_FOUND | PROCESSING_FAILED }
EventRegistrationResponse    { id: uuid, eventId: uuid, status: RegistrationStatus, createdAt: instant }
RegistrationStatus           CONFIRMED | CANCELLED | WAITLISTED | PENDING | FAILED | REVIEW
```

- `QUEUED`, `NOT_REGISTERED` and `FAILED` carry `registration: null`. `reason` is present **only** with `status: "FAILED"` and is omitted (not `null`) for every other status, so existing shapes are unchanged. A registration row with `CANCELLED` or `FAILED` is never returned in `registration` as an active state.
- `FAILED` is terminal for that attempt: the queued request was permanently refused after admission (`CANCELLED` the event was cancelled, `NOT_OPEN` / `CLOSED` the registration window or event status changed, `FULL` no seat could be reserved in the database, `PROCESSING_FAILED` the request could not be processed after bounded retries). The seat was returned and the caller may join again. `EVENT_NOT_FOUND` is part of the enum but is not observable (an unknown event answers `404`). `reason` is a code only, never exception text.
- `GroupEventResponse` (the create response, the only shape of an event in the backend): `id`, `trailId`, `title`, `description`, `capacity`, `seatsTaken`, `startsAt`, `endsAt`, `status` (`OPEN | CANCELLED | COMPLETED`), `createdAt`. It does **not** carry `registrationOpensAt` or `registrationClosesAt`.

### Error codes (`ProblemDetail.code`)

| HTTP | `code` | Endpoint(s) | Meaning |
|---|---|---|---|
| 401 | none (Spring) | all | No or invalid token / blank subject |
| 403 | `FORBIDDEN` | create, cancel | Valid token without the `event-admin` realm role. `ProblemDetail` with a generic `detail`; it never names the role or echoes the cause. Decided before any lookup, so a non-admin cannot probe event ids |
| 400 | `VALIDATION_ERROR` + `errors[]` | all; list and registrations list for invalid `page` / `size` / `scope` / `status` | Null event id or subject (not reachable from a valid UI); malformed UUID gives Spring's plain `400` |
| 404 | `EVENT_NOT_FOUND` | join, status, cancel (registration), detail, admin cancel | No such event |
| 409 | `FULL` | join | No seats left |
| 409 | `NOT_OPEN` | join | Registration has not opened (opens inclusive) |
| 409 | `CLOSED` | join, admin cancel | Registration closed (closes exclusive), or the event completed (admin cancel of a completed event) |
| 409 | `CANCELLED` | join | The event was cancelled |

The three eligibility conflicts are decided at admission, before a seat is taken. A caller who is **already admitted or registered** keeps the idempotent answer (`202 QUEUED` / `200` with the state) even after the event was cancelled or closed; the status endpoint then reports the outcome.
| 503 | `SEAT_COUNTER_NOT_READY` | join | The event exists but its seat counter is not loaded; retry later. Problem property `outcome: "NOT_EXECUTED"` (nothing changed). `Retry-After: 2` |
| 503 | `REDIS_ADMISSION_UNAVAILABLE` | join, status | The admission store is unreachable or timed out (fails closed). On **join** the problem carries `outcome: "UNKNOWN"`: the admission may have executed, so read the status before anything else. On a status read there is no `outcome` (nothing can have changed). `Retry-After: 2` |
| 503 | `TRAIL_SERVICE_UNAVAILABLE` | create only | Not used by the frontend |

## 3. Registration semantics and the state machine

Join path (backend): an atomic admission in Redis, then a background poller (1 s) reads the Redis stream and writes the Postgres registration (`PENDING` → `CONFIRMED` in one transaction). So a `202 QUEUED` becomes `CONFIRMED` after a short delay, and the status endpoint is the only way to see it.

How the status endpoint answers (`getMyRegistrationStatus`): an active database registration wins (`CONFIRMED`, `PENDING`, `REVIEW`, `WAITLISTED`); otherwise `QUEUED` if the caller is in the Redis admitted set; otherwise `FAILED` (with `reason`) if the most recent registration row of the caller for the event is `FAILED`; otherwise `NOT_REGISTERED`. A queued request normally ends in `CONFIRMED` or `FAILED`; the one known exception is a Redis release that failed after a committed cancel (see `015-registration-reliability.md`, "Residual leaks"): the caller is then still in the admitted set without a stream entry, so the status and a new join keep answering `QUEUED` until an operator removes the stale member.

Frontend mapping (the UI state is always derived from the last authoritative response, never from a request outcome alone):

| Backend signal | Frontend state | Terminal | UI meaning |
|---|---|---|---|
| status `CONFIRMED` | `confirmed` | yes | "You're registered." Cancel offered |
| status `QUEUED` (from `202` or from status) | `processing` | no: poll | "Your request is being processed." Never "registered" |
| status `PENDING` | `processing` | no: poll | Same as `QUEUED` (a transient server state) |
| status `REVIEW` | `review` | yes (for polling) | "Your registration is under review." The seat is held; no further polling |
| status `WAITLISTED` | `waitlisted` | yes (for polling) | Shown **only** when the backend reports it; never inferred from a queue state |
| status `NOT_REGISTERED` from an initial read or after a cancel | `not-registered` | yes | Register offered |
| status `NOT_REGISTERED` after polling a `QUEUED` request | `not-completed` | yes | "We couldn't complete your registration." The backend holds no registration and no queued request; the user may try again. Neutral wording (rare now: a cancel-then-fail race or lost Redis state) |
| status `FAILED` + `reason` | `failed(reason)` | yes | The queued request was refused after admission; map `reason` to a message (`CANCELLED`, `CLOSED`, `NOT_OPEN`, `FULL`, `PROCESSING_FAILED`). The user may join again |
| join `409 FULL / NOT_OPEN / CLOSED / CANCELLED` | `rejected(reason)` | yes | Definitive business refusal; the matching message |
| join/status `404 EVENT_NOT_FOUND` | `event-not-found` | yes | "This event isn't available." |
| join `503` (either code), network error, timeout, abort | `unknown` | no | "We couldn't confirm your registration status." Never failure, never success. The UI reads the status endpoint (automatic recovery read, then **Check status**) before saying anything; **Register** is not offered again until a read has succeeded |
| status read fails (any non-`404` error) | `unknown` | no | As above; the last known state is kept visible and labelled "last known" only when it came from the backend |
| bounded polling expires while `processing` | `processing-delayed` | no | "Still processing. This is taking longer than usual." + **Check again**; never failure |
| `401` | session handling | n/a | Existing auth layer (session expired) |

Rules:

- **No optimistic confirmation.** The UI shows `confirmed` only after a status or join response says `CONFIRMED`.
- **Duplicate submission guard.** One join in flight per event and subject (a ref guard plus disabled control); a `200` on a repeated join is the normal idempotent answer and is shown as the current state.
- **Join is never auto-retried.** A timeout or `503` after a join leaves the join outcome unknown; the next step is a status read, never a second join.
- **Bounded polling.** Poll `GET .../registrations/me` while `processing`: first read at 1 s, then ~1.5 s steps growing to ≤ 5 s, total budget 60 s, stops when the tab is hidden and resumes on visibility, stops on unmount or navigation, cancellable with an `AbortSignal`, single poll loop per event. A transient read failure inside the loop is retried within the budget; repeated failure ends in `unknown`.
- **Recovery.** On mount of any screen that shows the registration, one status read; `QUEUED` / `PENDING` resumes polling, so a refresh or navigation never loses the real state.
- **Cancel.** Offered only in `confirmed`. Two-step inline confirmation, one `DELETE`, then a status read decides the state (never assume it): `NOT_REGISTERED` = cancelled; still `CONFIRMED` = the cancel did not apply. `204` alone proves nothing, because it is returned when nothing was cancelled. Cancel is not offered in `processing`, `review`, or `waitlisted` (the backend does not cancel those).
- **No business waitlist.** `QUEUED` / `PENDING` are technical processing states and are never labelled waitlist or queue position.

## 4. Read APIs and remaining gaps

Stage 2 provides the read APIs the frontend lacked. The rows below show what is closed and what remains.

| Needed by the UI | Status | Notes |
|---|---|---|
| Event discovery (list, filters) | **Provided**: `GET /api/group-events` (`scope`, `status`, paging). There is no text search | The frontend can drop its development fixtures for the list |
| Event detail (title, description, capacity, registered count, times, trail, status, registration window) | **Provided**: `GET /api/group-events/{id}` | `registeredCount` is the persisted count |
| My Events | **Provided**: `GET /api/group-events/registrations/me` | Persisted rows only; the frontend shows the active row per event |
| Registration window on the event | **Provided**: `registrationOpensAt` / `registrationClosesAt` on the summary and detail (the create response `GroupEventResponse` still omits them) | The backend's `409` stays the authority for eligibility |
| Reason for a failed queued registration | Provided (stage 1): status `FAILED` + `reason` | |
| Cancelling a `QUEUED` admission | Not implemented | Cancel hidden while `processing` |
| Production routing / CORS | Not implemented | Dev proxy only; the frontend adds `/api/group-events/**` -> 8084 |
| Event edit / delete, organizer management | Not implemented (out of scope) | Admin can only create and cancel |

Resolved on `Dev_Capstone_Final` (stage 1): the former gap (a queued request whose processing threw stayed `QUEUED` indefinitely and leaked a seat) no longer exists. Business refusals at processing time end as `FAILED` with a `reason`; infrastructure failures are retried with backoff and, after the retry bound, also end as `FAILED` / `PROCESSING_FAILED`. `processing-delayed` still applies while the backend is slow or down (retries wait at least `min-idle`, 30 s by default, between attempts).
