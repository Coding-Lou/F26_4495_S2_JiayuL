# FEATURE-015 Group Events: Local Integration Runbook

Written 2026-11-29 from a verified local run. Everything marked "verified" was executed against the real backend (activity-service from branch `Dev_activity-service` at `42bedf7`, real Keycloak, real Postgres and Redis). Contract reference: `docs/features/015-group-events-api-contract.md` (not edited). Section 9 lists where the real backend differs from it.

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
| activity-service | 8084 | from a worktree of `Dev_activity-service` (section 2) | `GET /actuator/health` returns `{"groups":["liveness","readiness"],"status":"UP"}` (verified) |
| recommendation-service | 8083 | not started (needs OpenAI credentials) | n/a |
| Vite dev server | 5173 | `npm run dev` in `Project/Frontend` | pinned port; proxies `/api/group-events/**` to 8084 |

Databases: `user_db`, `trail_db`, `memory_db`, `plan_db`, `activity_db` (all exist). Never delete or recreate a database, volume or container.

## 2. Startup commands (verified)

`mvn` is not on the PATH here; use the Maven the wrappers downloaded: `~/.m2/wrapper/dists/apache-maven-3.9.16/<hash>/bin/mvn`. Java 21.

1. Infrastructure: `docker start outdoor-postgres outdoor-keycloak` (Redis is already up).
2. Export the database credentials without printing them. Values in `Project/.env` are quoted: strip the quotes.
   ```bash
   for k in POSTGRES_USER POSTGRES_PASSWORD; do
     v=$(grep -E "^$k=" Project/.env | head -1 | cut -d= -f2-); v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"; export $k="$v"
   done
   ```
3. Existing services, from the main tree (branch `Dev_Frontend`), one background process each:
   `cd Project/Backend && mvn -q -pl user-service spring-boot:run` (same for `trail-service`, `plan-service`, `memory-service`). Each is up in 5 to 10 seconds.
4. activity-service is an empty shell on `Dev_Frontend`. Use a separate worktree; the current branch is never switched:
   ```bash
   git worktree add <dir>/activity-wt Dev_activity-service
   cd <dir>/activity-wt/Project/Backend   # the worktree's backend
   mvn -q -pl activity-service spring-boot:run
   ```
   On first start Flyway applied the pending migration `V2 event registrations` to `activity_db` (the database was at V1 with an empty `group_events`); that is the service's normal startup, not a repair. `ddl-auto` is `validate`.
5. Smoke: `curl localhost:8084/actuator/health`, `curl localhost:8082/api/trails`.

`mvn spring-boot:run` forks the application JVM: record both the launcher PID and the child (the one listening on the port, `lsof -nP -iTCP:8084 -sTCP:LISTEN`).

## 3. Environment variables (names only)

| Variable | Used by | Meaning / default |
|---|---|---|
| `POSTGRES_USER`, `POSTGRES_PASSWORD` | every service, harness psql | database login; also the activity-service datasource default |
| `ACTIVITY_DB_URL`, `ACTIVITY_DB_USERNAME`, `ACTIVITY_DB_PASSWORD` | activity-service | default `jdbc:postgresql://localhost:5432/activity_db`, user and password from `POSTGRES_*` |
| `ACTIVITY_REDIS_HOST`, `ACTIVITY_REDIS_PORT` | activity-service | default `localhost`, `6379` |
| `ACTIVITY_REDIS_CONNECT_TIMEOUT`, `ACTIVITY_REDIS_TIMEOUT` | activity-service | defaults `1s`, `2s` (a paused Redis answers 503 after about 2 s) |
| `ACTIVITY_REGISTRATION_POLLER_ENABLED` | activity-service | default `true`; `false` leaves joins `QUEUED` |
| `TRAIL_SERVICE_BASE_URL` | activity-service | default `http://localhost:8082` (trail existence check at event creation) |
| `ACTIVITY_JWT_ISSUER_URI`, `ACTIVITY_JWT_JWK_SET_URI` | activity-service | defaults point at `http://localhost:8180/realms/outdoor-trip` |
| `E2E_USER_PASSWORD` | harness | password for the throwaway users (required, 8+ characters) |
| `E2E_ACTIVITY_CONTROL`, `E2E_ACTIVITY_BACKEND_ROOT`, `E2E_RUN_DIR`, `E2E_MVN` | harness scenario 10 | see section 7 |
| `E2E_RUN_ID`, `E2E_USERS` (6), `E2E_OUT`, `E2E_ACTIVITY_URL`, `E2E_TRAIL_URL`, `E2E_KEYCLOAK_URL`, `E2E_REDIS_CONTAINER`, `E2E_POSTGRES_CONTAINER` | harness | optional |
| `VITE_GROUP_EVENTS_FIXTURES`, `VITE_GROUP_EVENTS_FIXTURE_IDS` | frontend dev | `true` plus comma-separated real event UUIDs |

## 4. Keycloak test accounts

- Realm `outdoor-trip` has registration on (verified: the registration form issues an authorization code immediately; no email verification).
- Client `outdoor-web` is a public PKCE client with standard flow only; direct grants are not enabled, so a password-grant token cannot be obtained. Tokens come from Authorization Code + PKCE (S256). Access token lifetime is 300 s.
- Throwaway users are named `otc-qa-<runid>-<n>` (email `<name>@example.test`) and are created through the same Create account form the app uses. The realm is never changed. There is no user cleanup (no admin credentials are used); the users are harmless.
- Scripted token acquisition: `Project/Frontend/e2e/group-events/keycloak.mjs` (`obtainToken({ username, password, register })`). It loads the auth page, submits the login form (or the registration form when the user does not exist yet), reads `code` from the `Location` header of the redirect to `http://localhost:5173/auth/callback` (that URL is never requested, so the dev server need not run) and exchanges it with the PKCE verifier. Token for a one-off curl:
  ```bash
  cd Project/Frontend && E2E_USER_PASSWORD=... node --input-type=module -e \
   'import {obtainToken} from "./e2e/group-events/keycloak.mjs";
    console.log((await obtainToken({username:"otc-qa-demo-1",password:process.env.E2E_USER_PASSWORD,register:true})).accessToken)'
  ```
  Treat the printed token as a secret; never write it to the repo.
- For browser QA, create the account by hand through the app's Create account button (password 8+ characters) with an `otc-qa-` username.

## 5. Creating test events (backend API only)

The product UI has no create form. Events are created with the real endpoint (authenticated; any signed-in user becomes the organizer):

```bash
curl -s -X POST http://localhost:8084/api/group-events \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{
  "trailId": "44444444-4444-4444-4444-444444444444",
  "title": "[otc-qa] Sunday group hike",
  "description": "Test event",
  "capacity": 20,
  "registrationOpensAt": "2026-11-29T00:00:00Z",
  "registrationClosesAt": "2026-12-06T00:00:00Z",
  "startsAt": "2026-12-07T16:00:00Z",
  "endsAt": "2026-12-07T20:00:00Z" }'
```

Returns `201` with `id, trailId, title, description, capacity, seatsTaken, startsAt, endsAt, status, createdAt` (no registration window fields). Fields: `trailId` must be a curated trail id from `GET http://localhost:8082/api/trails` (the 8 `DEMO_SEED` ids, e.g. `44444444-4444-4444-4444-444444444444` Bowen Lookout); `title` 1 to 160 chars; `description` at most 2000; `capacity` at least 1.

Validation read from `GroupEventService.create` on the branch (and verified): `startsAt` must be in the future; `endsAt` after `startsAt`; `registrationClosesAt` not after `startsAt`; `registrationOpensAt` before `registrationClosesAt`. `registrationOpensAt` may be in the past. Errors: `400 VALIDATION_ERROR` with `errors[]`; unknown trail `404 TRAIL_NOT_FOUND`; trail-service down `503 TRAIL_SERVICE_UNAVAILABLE`. Creation loads the Redis seat counter `groupevent:<id>:seats`.

Fresh ready-made events for UI testing: `node e2e/group-events/seed.mjs` (section 7) prints ids for open-20, open-1, full-1, not-open, closing (closes in 90 s) and cancelled.

### What the existing API cannot do

There is no endpoint to cancel or complete an event, to list events, or to read one event (`GET /api/group-events` and `GET /api/group-events/{id}` do not exist). Consequences for test data:

- A `CANCELLED` event can only be produced by a direct SQL UPDATE, a documented test-data exception, only on events you created yourself:
  `docker exec -e PGPASSWORD outdoor-postgres psql -U "$POSTGRES_USER" -d activity_db -c "update group_events set status='CANCELLED', updated_at=now() where id='<your event id>'"`
- A closed-window event is created by giving it `registrationClosesAt` a few seconds after creation (opens in the past, closes in about 4 s, starts later), then waiting. A not-yet-open event has `registrationOpensAt` in the future.
- Important: on this backend a join to a cancelled, closed or not-yet-open event is NOT refused with `409`. See section 9.

## 6. Test data requirements

- At least 2 throwaway users (6 are used for the concurrency scenario). Only one account would make S3 and S4 NOT RUN; do not fake identities.
- Seat counters live in Redis: never flush it. The harness only reads keys of its own events and pauses/unpauses the container (always unpauses).
- Every event is a fresh random UUID. The Redis stream `groupevent:registrations` and consumer group `group-event-registration` did not exist before the first run (the service created them); they now hold the harness's records. Records of cancelled, closed and not-open events stay pending forever (section 9).

## 7. The harness

Location: `Project/Frontend/e2e/group-events/` (`run.mjs`, `helpers.mjs`, `keycloak.mjs`, `activity-control.sh`, `seed.mjs`). Node 20+, built-in fetch, no packages, no files in the repo hold credentials.

```bash
cd Project/Frontend
export E2E_USER_PASSWORD='<throwaway password>'          # required
# optional: psql cross-checks and the CANCELLED-event SQL exception
export POSTGRES_USER=... POSTGRES_PASSWORD=...
# optional: scenario 10 (restart of ONLY the activity-service that the control script started)
export E2E_ACTIVITY_CONTROL=$PWD/e2e/group-events/activity-control.sh
export E2E_ACTIVITY_BACKEND_ROOT=<activity worktree>/Project/Backend
export E2E_RUN_DIR=<writable dir>     # holds activity.pid (the launcher PID of the running service) and the log
export E2E_MVN=<path to mvn>
node e2e/group-events/run.mjs [--only 1,3,9b]
node e2e/group-events/seed.mjs
```

Exit code 1 when any scenario FAILs; `E2E_OUT=<file>` writes the JSON report.

Scenarios (a scenario is PASS only when every check passed against the real backend):

| # | Scenario | What it checks |
|---|---|---|
| 0 | Event creation | 201 shape; 400 VALIDATION_ERROR (past start); 404 TRAIL_NOT_FOUND |
| 1 | Join | 202 QUEUED `registration:null`, then CONFIRMED; latency; db and Redis counters |
| 2 | Duplicate join | second POST immediately, then after CONFIRMED; `seats_taken` 1, one active registration, Redis counter |
| 3 | Last seat race | capacity 1, 6 users at once: exactly one 202, five 409 FULL, losers NOT_REGISTERED |
| 4 | Full event | 409 FULL; registered user rejoining gets 200 CONFIRMED |
| 5 | Cancelled event | expects 409 CANCELLED (needs the SQL exception) |
| 6 | Closed window / not open | expects 409 CLOSED and 409 NOT_OPEN |
| 7 | Status recovery | status right after join without polling; repeated and fresh-session reads consistent |
| 8 | Cancel | 204; NOT_REGISTERED; second DELETE 204; DELETE with nothing to cancel 204; seat released in db and Redis; re-join |
| 9 | Redis paused | join and status 503 REDIS_ADMISSION_UNAVAILABLE; recovery; always unpauses |
| 9b | Cancel while Redis paused | database cancel and Redis counter consistency |
| 9c | Processing after an outage | observation of what happens to a request that got 503 |
| 10 | Poller off then on | stays QUEUED, DELETE while QUEUED is a no-op, CONFIRMED after the poller restarts |
| 11 | Errors | unknown event 404 EVENT_NOT_FOUND (join, status, cancel); malformed id 400; no or bad token 401 |

Do not run scenarios 5 and 6 while another test is using the stack in the same second: the unprocessable admissions are harmless in isolation but see section 9.

## 8. Results of the 2026-11-29 run (run id `697ab4`)

PASS: S0, S1, S2, S3, S4, S7, S8, S9, S9b, S9c, S10, S11. FAIL (backend differs from the contract): S5, S6. NOT RUN / BLOCKED: none. Observed timings: POST join 3 to 35 ms; 202 to CONFIRMED 126 to 909 ms (a 1 s poller; polled every 100 ms); 503 answers after about 2.0 s (Redis timeout); recovery after `docker unpause` within 15 ms; after restarting with the poller on, the unprocessed stream record was consumed in about 130 ms.

## 9. Backend facts that differ from the API contract

1. 409 `NOT_OPEN`, `CLOSED`, `CANCELLED` are not returned by `POST .../registrations` (verified S5, S6). Join admission is decided only by Redis (seat counter and admitted set). A cancelled, closed or not-yet-open event still has a loaded seat counter, so the join returns `202 QUEUED`. The event status and the registration window are checked only later, by the background consumer (`tryReserveSeat`); it throws, the exception is logged (`EventRegistrationException`), the record is not acknowledged and the user stays in the admitted set. The status endpoint then returns `QUEUED` indefinitely (observed 8 s), `seats_taken` stays 0, and the Redis seat counter stays decremented (a leaked seat; observed counter 2 of 3). Only `FULL` (and `EVENT_NOT_FOUND`, `REDIS_ADMISSION_UNAVAILABLE`, `SEAT_COUNTER_NOT_READY`) is reachable from the join. The frontend's `rejected(CLOSED | NOT_OPEN | CANCELLED)` states cannot occur against this backend; those events appear as `processing`, then `processing-delayed`. The queued entry cannot be released (a `DELETE` while QUEUED returns 204 and changes nothing; verified S10).
2. A duplicate join before the first one is processed returns `202 QUEUED` (not `200`); once the registration exists it returns `200` with the state (verified S2).
3. A join answered `503 REDIS_ADMISSION_UNAVAILABLE` may still take effect: Redis executes the buffered command after it resumes (S9c: the 503 user was CONFIRMED right after unpause). This matches the contract's "outcome unknown". In S9 (a join and a status read both answered 503 during the pause) the user's request was left `QUEUED` for more than 10 s in 4 of 4 runs, in S9c (join only) it completed: a record read by the poller during the outage can be delivered to a consumer and never processed (the group's `pending` count grows; pending records are never reclaimed). Treat 503 followed by `QUEUED` as possibly permanent.
4. Cancel while Redis is paused: `204`, the database registration is cancelled and, after Redis resumes, the status is `NOT_REGISTERED`, the counter is restored and re-join works (S9b PASS).
5. Event creation can also return `404 TRAIL_NOT_FOUND` (the contract lists only `503 TRAIL_SERVICE_UNAVAILABLE`); create is outside the frontend.
6. Problem bodies carry `title, status, detail, instance, code` for `409`, `404`, `503`; the malformed-id `400` and the `401` have no `code` (as the contract says).
7. `GET /registrations/me` for a user who already has a database registration answers from Postgres even while Redis is down (`200 CONFIRMED`, verified); only users without one get the `503`.
8. activity-service starts a consumer name per process (`activity-<uuid>`); a restart adds a consumer to the group. Records that were never delivered (poller off) are consumed after a restart (verified S10); records delivered but not processed stay pending.
9. No gateway route, CORS or production routing for `/api/group-events/**` (unchanged).
