# FEATURE-015 Group Events: Backend API Contract Inventory

Source: `activity-service` on branch `Dev_activity-service` (inspected 2026-11-29 at commit `42bedf7` with `git show`; that branch is not merged into `Dev_Frontend`, and no backend file was changed). Package `com.jay.outdoor.activity`. Service port 8084. This inventory is the authoritative frontend contract for Group Events. When the backend branch changes, re-inspect and update this file.

## 1. Authentication and routing

- Every endpoint requires a Keycloak bearer token (`anyRequest().authenticated()`; only `/actuator/health*` and `/actuator/prometheus` are open). The owner is the token `sub`; it is never sent in a body or URL.
- Browser path: the Vite dev proxy has no `/api/group-events/**` rule yet. The frontend adds `/api/group-events/**` → `http://localhost:8084` (frontend config only). There is no gateway and no CORS on activity-service, so production routing is an open deployment item (same class as Memories and Plans).
- Errors use Spring `ProblemDetail` with a custom `code` property (`application/problem+json`), `instance`, `detail`. A malformed `eventId` path value is rejected by Spring with its default `400` (no `code`).

## 2. Endpoints consumed

| Method | Path | Success | Meaning |
|---|---|---|---|
| POST | `/api/group-events/{eventId}/registrations` | `202` `{ status: "QUEUED", registration: null }` or `200` `{ status, registration }` | Join. No body. `202` = admitted to the processing queue, **not** registered. `200` = an active registration already exists (the current state is returned) |
| GET | `/api/group-events/{eventId}/registrations/me` | `200` `{ status, registration }` | The caller's authoritative registration state for one event |
| DELETE | `/api/group-events/{eventId}/registrations` | `204` always | Cancel the caller's registration. Idempotent: `204` even when nothing was cancelled. Only a `CONFIRMED` registration is cancelled; a `QUEUED` admission is not affected |

`POST /api/group-events` (create) exists. **The frontend never calls it and has no UI for it.**

### Response shapes

```text
MyRegistrationStatusResponse { status: CONFIRMED | PENDING | QUEUED | REVIEW | WAITLISTED | NOT_REGISTERED,
                               registration: EventRegistrationResponse | null }
EventRegistrationResponse    { id: uuid, eventId: uuid, status: RegistrationStatus, createdAt: instant }
RegistrationStatus           CONFIRMED | CANCELLED | WAITLISTED | PENDING | FAILED | REVIEW
```

- `QUEUED` and `NOT_REGISTERED` carry `registration: null`. `CANCELLED` and `FAILED` are never returned as an active state.
- `GroupEventResponse` (the create response, the only shape of an event in the backend): `id`, `trailId`, `title`, `description`, `capacity`, `seatsTaken`, `startsAt`, `endsAt`, `status` (`OPEN | CANCELLED | COMPLETED`), `createdAt`. It does **not** carry `registrationOpensAt` or `registrationClosesAt`.

### Error codes (`ProblemDetail.code`)

| HTTP | `code` | Endpoint(s) | Meaning |
|---|---|---|---|
| 401 | none (Spring) | all | No or invalid token / blank subject |
| 400 | `VALIDATION_ERROR` + `errors[]` | all | Null event id or subject (not reachable from a valid UI); malformed UUID gives Spring's plain `400` |
| 404 | `EVENT_NOT_FOUND` | join, status, cancel | No such event |
| 409 | `FULL` | join | No seats left |
| 409 | `NOT_OPEN` | join | Registration has not opened |
| 409 | `CLOSED` | join | Registration closed, or the event completed |
| 409 | `CANCELLED` | join | The event was cancelled |
| 503 | `SEAT_COUNTER_NOT_READY` | join | The event exists but its seat counter is not loaded; retry later |
| 503 | `REDIS_ADMISSION_UNAVAILABLE` | join, status | The admission store is unreachable (fails closed); the outcome is unknown, retry later |
| 503 | `TRAIL_SERVICE_UNAVAILABLE` | create only | Not used by the frontend |

## 3. Registration semantics and the state machine

Join path (backend): an atomic admission in Redis, then a background poller (1 s) reads the Redis stream and writes the Postgres registration (`PENDING` → `CONFIRMED` in one transaction). So a `202 QUEUED` becomes `CONFIRMED` after a short delay, and the status endpoint is the only way to see it.

How the status endpoint answers (`getMyRegistrationStatus`): an active database registration wins (`CONFIRMED`, `PENDING`, `REVIEW`, `WAITLISTED`); otherwise `QUEUED` if the caller is in the Redis admitted set; otherwise `NOT_REGISTERED`.

Frontend mapping (the UI state is always derived from the last authoritative response, never from a request outcome alone):

| Backend signal | Frontend state | Terminal | UI meaning |
|---|---|---|---|
| status `CONFIRMED` | `confirmed` | yes | "You're registered." Cancel offered |
| status `QUEUED` (from `202` or from status) | `processing` | no: poll | "Your request is being processed." Never "registered" |
| status `PENDING` | `processing` | no: poll | Same as `QUEUED` (a transient server state) |
| status `REVIEW` | `review` | yes (for polling) | "Your registration is under review." The seat is held; no further polling |
| status `WAITLISTED` | `waitlisted` | yes (for polling) | Shown **only** when the backend reports it; never inferred from a queue state |
| status `NOT_REGISTERED` from an initial read or after a cancel | `not-registered` | yes | Register offered |
| status `NOT_REGISTERED` after polling a `QUEUED` request | `not-completed` | yes | "We couldn't complete your registration." The backend holds no registration and no queued request; the user may try again. Neutral wording, no reason (none is returned) |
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

## 4. Missing read APIs (backend dependencies, not implemented by the frontend)

| Needed by the UI | Missing | Frontend behavior until it exists |
|---|---|---|
| Event discovery (list, filters, search) | `GET /api/group-events` | Production adapter reports "not available"; the Events page shows an explicit limited state. Development fixtures render the real UI |
| Event detail (title, description, capacity, seats taken, times, trail, status, registration window) | `GET /api/group-events/{id}` | Same. The registration panel still works for a real event id because it only needs the id |
| My Events (events the caller registered for) | `GET /api/group-events/registrations/me` (or `GET /api/users/me/events`) | Production My Events lists only events whose ids this browser session already touched (opened or joined), each state re-read from the backend; documented as limited |
| Registration window on the event | `registrationOpensAt` / `registrationClosesAt` on `GroupEventResponse` | The UI never computes eligibility from times it does not have; the backend's `409` is the authority |
| Reason for a failed queued registration | Any terminal reason or `FAILED` surfaced by the status endpoint | `not-completed` has no reason text |
| Cancelling a `QUEUED` admission | Release path for an admitted-but-unprocessed user | Cancel hidden while `processing` |
| Production routing / CORS | Gateway route or CORS for `/api/group-events/**` | Dev proxy only |

Observed backend gap affecting the state machine: if the background processing of a queued request throws (for example the event closed between admission and processing), the stream record is not acknowledged and the admitted entry is not released in the code inspected, so the status can stay `QUEUED` indefinitely. The frontend's bounded polling ends in `processing-delayed` (never failure) for that case.
