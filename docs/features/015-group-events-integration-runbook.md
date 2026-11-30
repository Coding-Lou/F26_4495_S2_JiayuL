# FEATURE-015 Group Events: Local Integration Runbook

Rewritten 2026-11-29 (stage 3) from a verified local run of branch `Dev_Capstone_Final`: activity-service from the main working tree (Flyway V1 to V3, registration reliability and read API / admin authorization stages), real Keycloak, real Postgres and real Redis. Everything marked "verified" was executed against that stack. Contract reference: `docs/features/015-group-events-api-contract.md` (not edited here); design notes: `015-registration-reliability.md`, `015-read-api-and-authorization.md`. Section 9 lists what the real backend does that the contract leaves open.

## 1. Services and ports

| Service | Port | How it is started | Health / liveness |
|---|---:|---|---|
| PostgreSQL / PostGIS (`outdoor-postgres`) | 5432 | `docker start outdoor-postgres` (existing container) | `docker exec outdoor-postgres pg_isready` |
| Keycloak (`outdoor-keycloak`, realm `outdoor-trip`) | 8180 | `docker start outdoor-keycloak` (takes about a minute) | `GET http://localhost:8180/realms/outdoor-trip` returns 200 |
| Redis 7 (`outdoor-redis`, standalone, not in compose) | 6379 | already running; holds the user's own data | `docker exec outdoor-redis redis-cli PING` |
| user-service | 8081 | `mvn -pl user-service spring-boot:run` | no actuator; an unauthenticated `GET /api/users/me` returns 401 (the service is up) |
| trail-service | 8082 | `mvn -pl trail-service spring-boot:run` | `GET /api/trails` unauthenticated returns 200 with the 8 curated trails |
| memory-service | 8085 | `mvn -pl memory-service spring-boot:run` | no actuator; unauthenticated call returns 401 |
| plan-service | 8086 | `mvn -pl plan-service spring-boot:run` | no actuator; unauthenticated call returns 401 |
| activity-service | 8084 | `mvn -pl activity-service spring-boot:run` from the same `Project/Backend` (section 2) | `GET /actuator/health` returns `{"groups":["liveness","readiness"],"status":"UP"}` |
| recommendation-service | 8083 | not started (needs OpenAI credentials) | n/a |
| Vite dev server | 5173 | `npm run dev` in `Project/Frontend` | pinned port; proxies `/api/group-events/**` to 8084 |

Databases: `user_db`, `trail_db`, `memory_db`, `plan_db`, `activity_db` (all exist). Never delete or recreate a database, volume or container.

## 2. Startup commands (verified)

`mvn` is not on the PATH here; use the Maven the wrappers downloaded: `~/.m2/wrapper/dists/apache-maven-3.9.16/<hash>/bin/mvn`. Java 21. All services, activity-service included, now start from the one working tree (`Project/Backend`, branch `Dev_Capstone_Final`); a separate worktree is no longer needed.

1. Infrastructure: `docker start outdoor-postgres outdoor-keycloak` (Redis is already up).
2. Export the database credentials without printing them. Values in `Project/.env` are quoted: strip the quotes.
   ```bash
   for k in POSTGRES_USER POSTGRES_PASSWORD; do
     v=$(grep -E "^$k=" Project/.env | head -1 | cut -d= -f2-); v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"; export $k="$v"
   done
   ```
3. Services, one background process each, from `Project/Backend`:
   `mvn -q -pl user-service spring-boot:run` (same for `trail-service`, `plan-service`, `memory-service`). Each is up in 5 to 10 seconds.
4. activity-service for the harness: start it through `e2e/group-events/activity-control.sh poller-on` (it records the launcher PID in `$E2E_RUN_DIR/activity.pid`, so the harness can later restart exactly that process) with `ACTIVITY_REGISTRATION_MIN_IDLE=2s` exported (section 3). The first start applied Flyway `V3 registration failure reason` to `activity_db` (it was at V2): normal startup; `ddl-auto` is `validate`. A migration checksum or version mismatch is a stop-and-report, never repaired. Without the control script: `mvn -q -pl activity-service spring-boot:run` in the background.
5. Smoke: `curl localhost:8084/actuator/health`, `curl localhost:8082/api/trails`.

`mvn spring-boot:run` forks the application JVM: record both the launcher PID and the child (the one listening on the port, `lsof -nP -iTCP:8084 -sTCP:LISTEN`). The control script's log is `$E2E_RUN_DIR/activity-service.log`.

## 3. Environment variables (names only)

| Variable | Used by | Meaning / default |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | every service, harness psql | database login; also the activity-service datasource default |
| `ACTIVITY_DB_URL`, `ACTIVITY_DB_USERNAME`, `ACTIVITY_DB_PASSWORD` | activity-service | default `jdbc:postgresql://localhost:5432/activity_db`, user and password from `POSTGRES_*` |
| `ACTIVITY_REDIS_HOST`, `ACTIVITY_REDIS_PORT` | activity-service | default `localhost`, `6379` |
| `ACTIVITY_REDIS_CONNECT_TIMEOUT`, `ACTIVITY_REDIS_TIMEOUT` | activity-service | defaults `1s`, `2s` (a paused Redis answers 503 after about 2 s) |
| `ACTIVITY_REGISTRATION_POLLER_ENABLED` | activity-service | default `true`; `false` leaves joins `QUEUED` (harness scenarios 10, R3, R3b) |
| `ACTIVITY_REGISTRATION_MIN_IDLE` | activity-service | reclaim threshold and retry backoff unit, default `30s`. **Set `2s` for local integration runs** so that a delivered-but-unprocessed entry is reclaimed within seconds instead of 30 s and more. It must exceed the longest normal processing time (one short transaction); 2 s did |
| `ACTIVITY_REGISTRATION_MAX_ATTEMPTS`, `ACTIVITY_REGISTRATION_BATCH_SIZE` | activity-service | defaults `5`, `10` |
| `ACTIVITY_ADMIN_ROLE` | activity-service | default `event-admin` (the realm role required to create and cancel events) |
| `TRAIL_SERVICE_BASE_URL` | activity-service | default `http://localhost:8082` (trail existence check at event creation) |
| `ACTIVITY_JWT_ISSUER_URI`, `ACTIVITY_JWT_JWK_SET_URI` | activity-service | defaults point at `http://localhost:8180/realms/outdoor-trip` |
| `E2E_USER_PASSWORD` | harness | password for the throwaway users and the admin user (required, 8+ characters) |
| `E2E_ADMIN_USER`, or `KEYCLOAK_ADMIN` + `KEYCLOAK_ADMIN_PASSWORD` | harness, seed | an existing `event-admin` user, or the Keycloak admin login used to create `otc-qa-admin-<runid>` (same names as in `Project/.env`; never printed) |
| `E2E_ACTIVITY_CONTROL`, `E2E_ACTIVITY_BACKEND_ROOT`, `E2E_RUN_DIR`, `E2E_MVN` | harness scenarios 10, R3, R3b | see section 7 |
| `E2E_RUN_ID`, `E2E_USERS` (6), `E2E_CONTENTION_USERS` (40), `E2E_OUT`, `E2E_CREDENTIALS_FILE` (seed), `E2E_ACTIVITY_URL`, `E2E_TRAIL_URL`, `E2E_KEYCLOAK_URL`, `E2E_REDIS_CONTAINER`, `E2E_POSTGRES_CONTAINER` | harness | optional |
| `VITE_GROUP_EVENTS_FIXTURES`, `VITE_GROUP_EVENTS_FIXTURE_IDS` | frontend dev | development fixtures; the real read APIs exist now, so the real backend is the default |

## 4. Keycloak accounts and the admin role

- Realm `outdoor-trip` has registration on (verified: the registration form issues an authorization code immediately; no email verification).
- Client `outdoor-web` is a public PKCE client with standard flow only; direct grants are not enabled, so a password-grant token cannot be obtained. Tokens come from Authorization Code + PKCE (S256). Access token lifetime is 300 s.
- Throwaway normal users are named `otc-qa-<runid>-<n>` (email `<name>@example.test`) and are created through the same Create account form the app uses (`keycloak.mjs`, `obtainToken({ username, password, register })`: it loads the auth page, submits the login or registration form, reads `code` from the `Location` redirect to `http://localhost:5173/auth/callback`, which is never requested, so the dev server need not run, and exchanges it with the PKCE verifier). 40 users registered in parallel in 2 to 8 s. No user cleanup exists; the users are harmless.
- **Admin role (local-dev realm change, made 2026-11-29).** Create and cancel of events need the realm role `event-admin` in the access token (`realm_access.roles`). In the user's local realm `outdoor-trip` the following was changed through the Keycloak admin REST API (master-realm admin credentials from `Project/.env`, never printed) and nothing else:
  1. realm role `event-admin` created (it did not exist; the realm had only the built-in roles);
  2. throwaway user `otc-qa-admin-92bea0` (email `otc-qa-admin-92bea0@example.test`, password = the throwaway password, email verified) created and the role assigned.

  No client scope or mapper change was needed: client `outdoor-web` already has the default `roles` client scope, so the token carried `realm_access.roles = ["event-admin", "offline_access", "default-roles-outdoor-trip", "uma_authorization"]` immediately (verified by decoding the claim names only; the token is never printed). The same setup is scripted and idempotent in `e2e/group-events/keycloak-admin.mjs` (re-running it reports "nothing to do"):
  ```bash
  cd Project/Frontend
  KEYCLOAK_ADMIN=... KEYCLOAK_ADMIN_PASSWORD=... E2E_USER_PASSWORD=... node e2e/group-events/keycloak-admin.mjs otc-qa-admin-<hex>
  ```
  The harness calls it itself when `E2E_ADMIN_USER` is not set and `KEYCLOAK_ADMIN` is. To undo: delete the user and the role `event-admin` in the Keycloak admin console. Normal throwaway users get `403 FORBIDDEN` on create and cancel (verified, scenario R2).
- Scripted token for a one-off curl (treat the printed token as a secret; never write it to the repo):
  ```bash
  cd Project/Frontend && E2E_USER_PASSWORD=... node --input-type=module -e \
   'import {obtainToken} from "./e2e/group-events/keycloak.mjs";
    console.log((await obtainToken({username:"otc-qa-demo-1",password:process.env.E2E_USER_PASSWORD,register:true})).accessToken)'
  ```
- For browser QA, `seed.mjs` creates `otc-qa-ui-<runid>-a`, `-b` and `-filler` users and writes names and password to the file named by `E2E_CREDENTIALS_FILE` (mode 0600). Or create an account by hand through the app's Create account button (password 8+ characters, an `otc-qa-` username).

## 5. Creating and cancelling test events (backend API only)

The product UI has no create form. Events are created and cancelled with the real admin-only endpoints (bearer token of a user holding `event-admin`):

```bash
curl -s -X POST http://localhost:8084/api/group-events \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H 'Content-Type: application/json' -d '{
  "trailId": "44444444-4444-4444-4444-444444444444",
  "title": "[otc-qa] Sunday group hike",
  "description": "Test event",
  "capacity": 20,
  "registrationOpensAt": "2026-11-29T00:00:00Z",
  "registrationClosesAt": "2026-12-06T00:00:00Z",
  "startsAt": "2026-12-07T16:00:00Z",
  "endsAt": "2026-12-07T20:00:00Z" }'
curl -s -X POST http://localhost:8084/api/group-events/<id>/cancel -H "Authorization: Bearer $ADMIN_TOKEN"   # 204, idempotent
```

Create returns `201` with `id, trailId, title, description, capacity, seatsTaken, startsAt, endsAt, status, createdAt` (no registration window fields; read the event with `GET /api/group-events/{id}` for those). `trailId` must be a curated trail id from `GET http://localhost:8082/api/trails` (the 8 `DEMO_SEED` ids, e.g. `44444444-4444-4444-4444-444444444444` Bowen Lookout); `title` 1 to 160 chars; `description` at most 2000; `capacity` at least 1. Validation: `startsAt` in the future; `endsAt` after `startsAt`; `registrationClosesAt` not after `startsAt`; `registrationOpensAt` before `registrationClosesAt` (the opens date may be in the past). Errors: `400 VALIDATION_ERROR` with `errors[]`; unknown trail `404 TRAIL_NOT_FOUND`; trail-service down `503 TRAIL_SERVICE_UNAVAILABLE`; normal user `403 FORBIDDEN`; no token `401`. Creation loads the Redis seat counter `groupevent:<id>:seats` and the admission meta `groupevent:<id>:meta` (`status`, `opensAt`, `closesAt`).

Fresh ready-made events for UI testing: `node e2e/group-events/seed.mjs` (section 7).

How to produce each state:

| State | How |
|---|---|
| open, full, not yet open | create with the matching capacity (full: let the capacity be taken), or `registrationOpensAt` in the future |
| closed window | `registrationClosesAt` a few seconds after creation (opens in the past, starts later), then wait |
| cancelled | `POST /api/group-events/{id}/cancel` (no SQL) |
| ended (past) | `startsAt` a few seconds ahead and `endsAt` shortly after, then wait |
| FAILED registration | admit users with the poller off (`activity-control.sh poller-off`), cancel the event (or let the window close), then `poller-on`: the queued users end `FAILED` with `reason` `CANCELLED` (`CLOSED`) |
| completed | **no API produces it.** `seed.mjs` marks one event it created itself `COMPLETED` with a single SQL `UPDATE` (test-data setup, needs `POSTGRES_*`; without them it is NOT RUN). The Redis meta is then stale (`OPEN`), so a join to it is admitted and ends `FAILED / CLOSED` at fulfillment |

## 6. Test data requirements

- At least 2 throwaway users (6 for the concurrency scenarios, 40 for the high-contention run); one admin user. Only one account would make the concurrency scenarios NOT RUN; do not fake identities.
- Seat counters live in Redis: never flush it. The harness only reads keys of its own events (`GET`, `SCARD`, `HGETALL`, `XLEN`, `XINFO GROUPS`) and pauses/unpauses the container in scenarios 9, 9b, 9c and R8 (always unpaused: in a `finally` and on SIGINT/SIGTERM).
- Every event is a fresh random UUID. The harness writes no SQL (reads only); `seed.mjs` writes one `UPDATE` for the completed event.
- The Redis stream `groupevent:registrations` and its consumer group `group-event-registration` are shared by every run. Each activity-service process adds a consumer name (`activity-<uuid>`) to the group (13 at the end of this session, after its restarts); idle names stay. The dead-letter stream `groupevent:registrations:dlq` stayed empty.

## 7. The harness

Location: `Project/Frontend/e2e/group-events/` (`run.mjs`, `helpers.mjs`, `keycloak.mjs`, `keycloak-admin.mjs`, `activity-control.sh`, `seed.mjs`). Node 20+, built-in fetch, no packages, no files in the repo hold credentials.

```bash
cd Project/Frontend
export E2E_USER_PASSWORD='<throwaway password>'                    # required
export POSTGRES_USER=... POSTGRES_PASSWORD=...                     # psql cross-checks (read-only SELECTs)
export E2E_ADMIN_USER=otc-qa-admin-<hex>                           # or KEYCLOAK_ADMIN + KEYCLOAK_ADMIN_PASSWORD
# scenarios 10, R3, R3b restart ONLY the activity-service that the control script started:
export E2E_ACTIVITY_CONTROL=$PWD/e2e/group-events/activity-control.sh
export E2E_ACTIVITY_BACKEND_ROOT=<repo>/Project/Backend           # the tree that holds activity-service
export E2E_RUN_DIR=<writable dir>     # holds activity.pid (launcher PID) and activity-service.log
export E2E_MVN=<path to mvn>
export ACTIVITY_REGISTRATION_MIN_IDLE=2s                           # inherited by the restarted service
$E2E_ACTIVITY_CONTROL poller-on                                    # start (or restart) activity-service under the control script
node e2e/group-events/run.mjs [--only 1,3,R1]
E2E_CREDENTIALS_FILE=<file> node e2e/group-events/seed.mjs
```

Exit code 1 when any scenario FAILs; `E2E_OUT=<file>` writes the JSON report. A whole run takes about 2.5 minutes (the service restarts and Redis pauses dominate). Scenarios run in this order: setup and registration scenarios, read and admin scenarios, concurrency, Redis pauses, then the restart scenarios.

A scenario is PASS only when every check passed against the real backend. "consistent" below = db `seats_taken` equals the active registrations, the Redis counter equals capacity minus seats, and the admitted set size equals seats.

| # | Scenario | What it checks |
|---|---|---|
| 0 | Event creation (admin) | 201 shape; 400 VALIDATION_ERROR (past start); 404 TRAIL_NOT_FOUND; Redis counter and meta loaded |
| 1 | Join | 202 QUEUED `registration:null`, then CONFIRMED; latency; consistent |
| 2 | Duplicate join | second POST immediately, then after CONFIRMED; one registration; consistent |
| 3 | Last seat race | capacity 1, 6 users at once: exactly one 202, five 409 FULL, losers NOT_REGISTERED |
| 4 | Full event | 409 FULL with problem shape; registered user rejoining gets 200 CONFIRMED; detail still 200 |
| 5 | Cancelled event | admin cancel 204, then join 409 CANCELLED at admission; counter untouched; Redis meta CANCELLED (no SQL) |
| 6 | Closed window / not open | join 409 CLOSED and 409 NOT_OPEN at admission; nothing admitted, counters untouched |
| 7 | Status recovery | status right after join without polling; repeated and fresh-session reads consistent |
| 8 | Cancel | 204; NOT_REGISTERED; second DELETE 204; nothing-to-cancel 204; seat released; re-join |
| 9 | Redis paused | join 503 `REDIS_ADMISSION_UNAVAILABLE` with `outcome: UNKNOWN` and `Retry-After: 2`; status 503 without `outcome` but with `Retry-After`; no stack text; the 503 user reaches CONFIRMED / NOT_REGISTERED / FAILED within 40 s; consistent |
| 9b | Cancel while Redis paused | database cancel, Redis counter restored, re-join |
| 9c | Two 503 users | both reach a terminal state; a fresh join after recovery works; consistent |
| R8 | Pending recovery | 6 admitted users, Redis paused 5 s across poller cycles: all CONFIRMED, no pending entries; then 6 joins sent while paused (503 UNKNOWN): all reach a terminal state; consistent |
| 10 | Poller off then on | stays QUEUED, DELETE while QUEUED is a no-op, queued admission not counted in `registeredCount` or listed in mine, CONFIRMED after the poller restarts |
| 11 | Errors | unknown event 404 EVENT_NOT_FOUND (join, status, cancel); malformed id 400; no or bad token 401 |
| R1 | Read APIs | list shape, paging (size 2 / 4 / last / beyond), scope upcoming / past / all and order across all pages (tie broken by id), status filter, eleven kinds of invalid parameter -> 400 `VALIDATION_ERROR` with `errors[]` (several at once), detail (open, full, cancelled, past), 404, 400, 401, `registrations/me` not shadowed by `{eventId}`, only the caller's rows, other users' rows invisible, a `subject` parameter ignored, `scope` and paging on mine |
| R2 | Admin matrix | create: no token 401, invalid token 401, normal user 403 `FORBIDDEN` (generic body), admin 201; cancel: 401, normal user 403 for an existing and an unknown id, admin 204, idempotent 204, unknown 404, malformed 400; join then 409 CANCELLED |
| R3 | Queued then cancelled | poller off; A and B admitted; admin cancels; C refused 409 CANCELLED; poller on: A and B end `FAILED / CANCELLED`, db rows `FAILED/CANCELLED`, counter restored to capacity, admitted set empty; B then joins an open event and is CONFIRMED |
| R3b | Window closes while queued | poller off; join before close, late join 409 CLOSED; poller on: the queued user ends `FAILED / CLOSED`; counters restored |
| R4 | Concurrency | last seat with 6 users again; then capacity 10 with 40 users at once: exactly 10 x 202 and 30 x 409 FULL, all 10 CONFIRMED, db has exactly 10 CONFIRMED and no duplicates; 5 concurrent cancels; the 30 losers join at once: exactly 5 new seats; consistent after each wave |
| R5 | Idempotency | 10 simultaneous joins by one user, 3 simultaneous cancels (seat released once), cancel then rejoin with a new registration id, mine lists CONFIRMED then CANCELLED |
| R6 | Cancel effects | cancel a CONFIRMED registration: NOT_REGISTERED, `registeredCount` in detail and list drops, mine shows CANCELLED; admin cancels the event: a CONFIRMED user keeps `CONFIRMED` (mine: eventStatus CANCELLED + registrationStatus CONFIRMED), join stays an idempotent 200, may still withdraw |
| R7 | FAILED state | status `FAILED` + `reason`, listed in mine, DELETE is a no-op, re-join is evaluated afresh (409 CANCELLED, not blocked as duplicate), counters unchanged (depends on R3) |

Seed set (`seed.mjs`, run 1410fe): open-20, open-1, full-1, not-open, closing-90s, closed-window, cancelled, cancelled-with-registration (user `ui-a` CONFIRMED on a cancelled event), past-registered (ended; `ui-a` CONFIRMED), completed (SQL test-data setup). Users `ui-a`, `ui-b`, `filler`. Not seeded: a FAILED registration (needs the poller off, see R3).

## 8. Results of the 2026-11-29 stage 3 runs

Two complete runs, 23 scenarios each, against the live stack (activity-service with `ACTIVITY_REGISTRATION_MIN_IDLE=2s`): all PASS, exit code 0, 260 checks, none failed. Observed: join POST 2 to 90 ms (a 90 ms outlier right after a restart); 202 to CONFIRMED 77 to 1360 ms; 40 simultaneous joins complete in about 30 ms; 503 answers after about 2.0 s (Redis timeout); recovery after `docker unpause` within 10 ms; after a poller restart the queued stream records were processed within about 1.5 s of the service reporting healthy; a user whose join got `503 UNKNOWN` was CONFIRMED 10 to 1360 ms after unpause. The reclaim path (`XCLAIM` after `min-idle`) was **not** observed to trigger: no run needed more than 1.4 s and the group's `pending` count was 0 after every outage, so that path is covered only by the backend's `GroupEventRegistrationRecoveryTests`, not live.

## 9. Backend behavior notes (current)

1. A join to a cancelled, closed or not-yet-open event is refused at admission with `409 CANCELLED`, `409 CLOSED`, `409 NOT_OPEN` and changes nothing (counter, admitted set, stream); verified scenarios 5, 6. The earlier behaviour (an admitted request stuck in `QUEUED` with a leaked seat) no longer exists.
2. A user already admitted or registered keeps the idempotent answer (`202 QUEUED` / `200 CONFIRMED`) after the event was cancelled; a registration of a cancelled event stays `CONFIRMED` by design; the user can still withdraw (R6).
3. A duplicate join before the first one is processed returns `202 QUEUED` (not `200`); once the registration exists it returns `200` with the state (S2, R5).
4. A join answered `503 REDIS_ADMISSION_UNAVAILABLE` carries `outcome: "UNKNOWN"` and `Retry-After: 2`; it may still take effect (Redis executes the buffered command after it resumes: S9, R8 phase 2). The status endpoint during the outage is `503` without `outcome`. Afterwards the user ends `CONFIRMED` (or `NOT_REGISTERED` if it did not execute, then a retry works); never permanently `QUEUED` (the old stuck state did not reproduce in any run).
5. Cancel while Redis is paused: `204`, the database registration is cancelled, after Redis resumes the status is `NOT_REGISTERED`, the counter is restored and re-join works (S9b).
6. `GET /registrations/me` for a user who already has a database registration answers from Postgres even while Redis is down (`200 CONFIRMED`); only users without one get the `503`.
7. `FAILED` is terminal for that attempt; whether a new join succeeds depends on the cause still holding (cancelled and closed events stay refused). `DELETE` on a `QUEUED` or `FAILED` registration is a `204` no-op. A successful re-join after `FAILED` cannot be produced end to end (every cause is an irreversible event state); backend tests cover it.
8. A `QUEUED` admission is in no read model: `registeredCount` does not count it and `registrations/me` does not list it; use the status endpoint.
9. Event creation can also return `404 TRAIL_NOT_FOUND` (the contract lists the `503` case); create is outside the browser UI.
10. Problem bodies carry `title, status, detail, instance, code` for `409`, `404`, `403`, `503`; the malformed-id `400` and the `401` have no `code` (as the contract says).
11. No gateway route, CORS or production routing for `/api/group-events/**` (unchanged); there is no event edit or delete endpoint (`DELETE /api/group-events/{id}` is refused).
