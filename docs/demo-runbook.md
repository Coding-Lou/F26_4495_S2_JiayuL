# Capstone Demo Runbook (10 to 15 minutes)

A reproducible plan for presenting Outdoor Trip Companion with FEATURE-015 Group Events. Branch `Dev_Capstone_Final`.

Honesty notes for the presenter:

- Every command and URL below comes from files in the repository (cited). The **concurrent last-seat script in section 6 was written for this runbook and has not been executed by its author**: rehearse it once before the demo.
- No test or end-to-end result is stated here. Where a result would go, this document says *see the final verification report*. Do not quote numbers from memory; show the report or run the test live.
- Nothing here changes code. Section 9 lists what to say if something fails.

Related: `deploy/local-demo/README.md` (the Docker stack), `docs/features/015-group-events-integration-runbook.md` (host-process stack), `docs/architecture.md`, `docs/features/015-registration-technical-design.md`.

---

## 1. Two ways to start

| | **A. Local Demo (recommended)** | B. Dev host-process stack |
|---|---|---|
| What | Everything in Docker: services, PostgreSQL, Redis, Keycloak, nginx edge, seed data | `mvn spring-boot:run` per service, Vite dev server, containers for PostgreSQL, Keycloak, Redis |
| Needs | Docker Desktop with Compose v2, about 6 GB for Docker, free ports 3000 and 8181 | Java 21, Maven, Node, Docker; PostgreSQL, Keycloak and a Redis container |
| App URL | `http://localhost:3000` | `http://localhost:5173` (pinned; Keycloak requires it) |
| Keycloak | `http://localhost:8181` (admin console `/admin`, `admin` / `admin-demo`) | `http://localhost:8180` |
| Accounts | `demo`, `demo2`, `demo-admin`, all with password `demo-password` | throwaway accounts created through the Create account form (`docs/features/015-group-events-integration-runbook.md` section 4) |
| Group Events data | Seeded: eight events titled `Demo: ...` (section 3) | None. Creating an event needs the realm role `event-admin`, which the dev realm does not have until you create and assign it by hand (`docs/deployment.md` section 7). **Use A for the presentation.** |

### Start path A

```bash
scripts/demo-up.sh          # reuse existing images (builds missing ones), start, seed. First run on a machine without images: several minutes.
scripts/demo-up.sh --build  # after changing code: rebuild (cached layers are reused); the plain start warns "STALE" when an image is older than its source
scripts/demo-verify.sh      # smoke test of Group Events against the running demo (19 checks, cancels what it joins)
scripts/demo-restore.sh     # between rehearsals: demo and demo2 give their seats back, expired examples are recreated
```

Open `http://localhost:3000`. Stop with `scripts/demo-down.sh` (data kept) or `scripts/demo-down.sh --reset` (deletes the demo's data after asking).

Do this **the day before and again 30 minutes before**: a first build takes several minutes, and the seeded events are relative to the moment they were created (registration closes 5 days after seeding for most of them; `deploy/local-demo/seed/seed.py` `event_plans`). On an old volume the open events may have closed or started. Fix: `scripts/demo-down.sh --reset` then `scripts/demo-up.sh`, or create fresh events with the script in section 6.

Health check before presenting:

```bash
docker compose --env-file deploy/local-demo/.env.demo -f deploy/local-demo/docker-compose.demo.yml ps
```

Every service should show healthy. The sign-in page must open from `http://localhost:3000` (Keycloak on 8181). If the ports were changed after the first start, the realm must be reset (`deploy/local-demo/README.md`, Troubleshooting).

### Start path B (summary)

Follow `docs/features/015-group-events-integration-runbook.md` sections 1 to 4 (containers, exported database credentials without printing them, one `mvn -pl <service> spring-boot:run` per service, then `npm run dev` in `Project/Frontend`). Seeded events do not exist there; the harness in section 6 option B is the way to show concurrency.

---

## 2. Timeline (target 13 minutes, 15 with questions)

| Time | Segment | Where | Key message |
|---|---|---|---|
| 0:00 to 1:00 | 1. Introduction | slide or `docs/architecture.md` section 1 diagram | From "where should I go?" to "I'm ready", plus Group Events: limited seats, many people at once |
| 1:00 to 2:00 | 2. Login | `http://localhost:3000`, Sign in | Keycloak, Authorization Code + PKCE; credentials only on Keycloak |
| 2:00 to 3:30 | 3. Trail discovery, planner, packing | `/`, `/home`, trail detail | The existing product: map, AI planner, weather-aware packing |
| 3:30 to 4:30 | 4. Group Event discovery | `/events` | Server-side list with scope and status filters |
| 4:30 to 5:30 | 5. Event detail | `/events/<id>` | Facts, registration window, honest count |
| 5:30 to 7:30 | 6. Registration | same page | `202 QUEUED` is not "registered"; CONFIRMED only after the status read says so |
| 7:30 to 8:30 | 7. My Events | `/events/mine` | Persisted registrations plus this session's queued request |
| 8:30 to 9:30 | 8. Cancellation | event page | Two-step cancel; a 204 alone proves nothing, a status read decides |
| 9:30 to 12:00 | 9. Concurrent last seat | two windows, or the script | Exactly one winner; no oversell |
| 12:00 to 13:30 | 10. Architecture talking points | diagrams | Lua admission, stream, consumer, transaction, recovery |
| 13:30 to 15:00 | 11. Tests, limitations, future work | final verification report | Honest about what is not done |

If time is short drop segment 3 to one minute (show the Discover map and the planner answer only). Never drop segment 9.

---

## 3. Seeded data (Local Demo)

Accounts (`deploy/local-demo/README.md`):

| Account | Password | Role |
|---|---|---|
| `demo` | `demo-password` | ordinary user, with gear, an upcoming Plan, two past Plans, two Memories; confirmed on "Demo: Full house" |
| `demo2` | `demo-password` | ordinary user, empty account; confirmed on "Demo: Full house" |
| `demo-admin` | `demo-password` | realm role `event-admin` (may create and cancel events; the product has no create form) |

Events created by `seed.py` (titles verbatim; capacity in the title where it matters):

| Title | Capacity | Use in the demo |
|---|---:|---|
| `Demo: Sunday sunrise hike` | 20 | **Main registration demo** (open, many seats) |
| `Demo: Friendly lake-view walk` | 12 | spare open event |
| `Demo: Last seats (capacity 2)` | 2 | concurrency with `demo` and `demo2` |
| `Demo: Single seat (capacity 1)` | 1 | concurrency: exactly one winner |
| `Demo: Full house (capacity 2)` | 2 | already full: `demo` and `demo2` are confirmed; shows My Events and a refusal |
| `Demo: Registration opens soon` | 10 | refuses a join (not open) |
| `Demo: Registration closed` | 10 | refuses a join (closed) |
| `Demo: Cancelled hike` | 10 | cancelled by the admin |

---

## 4. Segment scripts

### 4.1 Introduction (1 min)

Say: the product takes a person from discovering a trail to being ready, and now to going together: an organizer publishes an event with a few seats, and many people press Register in the same second. The hard part is that the seat count must never be wrong and a user must never be told something false. Show `docs/architecture.md` section 1 (the services and ports diagram) for ten seconds: React app, one origin, Keycloak, seven services, PostgreSQL per service, Redis for Group Events.

### 4.2 Login (1 min)

1. Open `http://localhost:3000` (signed out: Hero, then Discover).
2. Select **Sign in**. You are redirected to Keycloak (`localhost:8181`). Sign in as `demo` / `demo-password`.
3. You land on `/home` (the planner). Say: tokens live in memory only; the services validate the JWT themselves; the edge does not authenticate. Optional: in browser devtools, Network, show `Authorization: Bearer ...` on an `/api/` call (do not zoom on the token).

### 4.3 Trail discovery, planner, packing (1.5 min)

1. Brand link, then the planner. Type: `a moderate hike with a lake view, around three hours`. (The Local Demo uses a local mock for the AI step, `deploy/local-demo/mocks/server.py`; weather is real unless `WEATHER_BASE_URL` was set to the mock.)
2. Open a recommendation, then **Choose this trail**, pick a date: Trip Preparation shows the forecast, recommended gear, Owned / Missing, Gear Readiness. Stop there; Group Events is the focus.

### 4.4 Group Event discovery (1 min)

1. Header link **Events** (`/events`). Say: this list is read from `GET /api/group-events` on PostgreSQL, 20 per page, ordered by the server; scope and status are query parameters validated by the server.
2. Point at the `Demo:` events. Use the status and scope controls once to show a server filter (devtools Network shows `?scope=...&status=...`).

### 4.5 Event detail (1 min)

Open `Demo: Sunday sunrise hike`. Point out title, time, capacity and count, the registration window (information only), and the **Registration** panel. Say: the count is the persisted number and does not move in real time; a full event still offers Register with an honest hint, because the server decides.

### 4.6 Registration (2 min)

1. Open devtools Network, filter `group-events`.
2. Press **Register for this event** once.
3. Show: `POST .../registrations` answers `202` with `{"status":"QUEUED","registration":null}`. The panel says **Your request is being processed.** and **You're not registered yet.** Say: `202` means "admitted to the queue", never "registered".
4. Within a second or two the panel says **You're registered.** Show the `GET .../registrations/me` requests that preceded it (first at 1 s, then growing steps) and the final `CONFIRMED`.
5. Talking point, 20 seconds: the click ran one atomic Redis script (check duplicate, check event status and window, check seats, then decrement, add to the admitted set, append to the stream, all as one unit); a background consumer then wrote PostgreSQL in one transaction with a conditional `UPDATE ... seats_taken < capacity`; only after the commit did it acknowledge the stream entry. `docs/features/015-registration-technical-design.md` section 1 has the diagram.

Optional evidence (read-only; Local Demo; run from the repository root):

```bash
C="docker compose --env-file deploy/local-demo/.env.demo -f deploy/local-demo/docker-compose.demo.yml"
$C exec postgres psql -U outdoor -d activity_db -c "select title, capacity, seats_taken from group_events where title like 'Demo:%' order by title"
$C exec redis redis-cli XINFO GROUPS groupevent:registrations
$C exec redis redis-cli XPENDING groupevent:registrations group-event-registration
$C exec activity-service wget -q -O - http://127.0.0.1:8084/actuator/prometheus | grep "^groupevent"
```

(`outdoor` is the default `POSTGRES_USER` in `.env.demo.example`; use your `.env.demo` value if you changed it. These commands only read. Do not run `FLUSHALL`, `DEL`, or `--reset` during the talk.)

### 4.7 My Events (1 min)

Header **Events**, then **My events** (`/events/mine`). Expect `Demo: Sunday sunrise hike` as **Registered**, and `Demo: Full house (capacity 2)` as **Registered** (seeded for `demo`). Say: this list is `GET /api/group-events/registrations/me`, persisted rows only; a request still queued has no row yet, so the page also remembers ids opened in this session (`sessionStorage`, bound to the subject, cleared on sign-out) and merges them.

### 4.8 Cancellation (1 min)

Back on `Demo: Sunday sunrise hike`, **Cancel registration**, then **Cancel registration** again in the confirmation (two steps; **Keep registration** is the safe choice). Panel: **Your registration was cancelled.** Show in Network: one `DELETE` (204), then a `GET .../registrations/me` that decides the state. Say: a `204` is returned even when nothing was cancelled, so the UI never trusts it alone. Server side: one transaction marks the row `CANCELLED` and decrements `seats_taken`; only after the commit does a guarded Redis script return the seat.

### 4.9 Concurrent last-seat demonstration (2.5 min)

See section 6 for the exact procedure. Short version for the UI: two browser windows (one normal, one private/incognito so the sessions are separate), `demo` and `demo2`, both on `Demo: Single seat (capacity 1)`, press Register at the same time. Expected behavior: one of them becomes **You're registered.**; the other is told **This event is full.** (`409 FULL` at admission). The script runs three users at the same instant and prints the result table.

### 4.10 Architecture talking points (1.5 min)

Pick three from `docs/engineering-decisions.md`:

1. *Admission in one Lua script*: nothing can interleave; every rejection changes nothing (D1, D2).
2. *PostgreSQL decides*: conditional `UPDATE`, `CHECK (seats_taken <= capacity)`, partial unique index (D3).
3. *At-least-once plus idempotent = effectively once*: commit before `XACK`, redelivery is harmless; recovery with `XPENDING` and `XCLAIM`; dead-letter stream (D4, D5, D6).
4. *Honest failure answers*: a `503` after the script may have run, so the API says `outcome: UNKNOWN` and the UI reads the status and never retries a join automatically (D9).

### 4.11 Tests, limitations, future work (1.5 min)

- Tests: *see the final verification report* for what was run and its results. Name the layers: backend tests use real PostgreSQL and Redis through Testcontainers (`AbstractIntegrationTest`), including two-hundred-users-for-ten-seats and the Redis-paused ambiguity test; frontend Vitest covers the state machine, poller and screens; an API-level harness exists in `Project/Frontend/e2e/group-events/`.
- Limitations (say them yourself before you are asked): cancel of a still-queued request is a no-op; a failed Redis release after a committed cancel leaves one seat short until repaired; a lost Redis seat counter is not rebuilt automatically; no dead-letter replay tool; offset paging; cancelling an event does not notify or change existing registrations. Full list: `docs/features/015-registration-technical-design.md` section 7.
- Future work: `docs/architecture.md` section 12.

---

## 5. Accounts and URLs at a glance (Local Demo)

| Purpose | Value |
|---|---|
| Application | `http://localhost:3000` (`DEMO_WEB_PORT`) |
| Group Events | `/events`, `/events/mine`, `/events/<event uuid>` |
| Sign-in (Keycloak) | `http://localhost:8181` (`DEMO_KEYCLOAK_PORT`); realm `outdoor-trip`; admin console `http://localhost:8181/admin` (`admin` / `admin-demo`) |
| Users | `demo`, `demo2`, `demo-admin`; password `demo-password` (a local placeholder from `deploy/local-demo/.env.demo.example`) |
| API through the edge | `http://localhost:3000/api/...` (the only path from a browser or script; services are not published on host ports) |

---

## 6. Concurrent last-seat demonstration

### Option A: two browsers (visual)

1. Window 1: normal browser, signed in as `demo`. Window 2: private window, signed in as `demo2`.
2. Both open `Demo: Single seat (capacity 1)` (`/events`, then the event). Both must show **You're not registered for this event.**
3. Put the windows side by side, hover Register in each, and press both as close together as you can (count down aloud). A human cannot guarantee simultaneity; if one request lands clearly before the other the outcome is the same (one winner), but it is a weaker demonstration. That is why option B exists.
4. Expected: one panel becomes **You're registered.**; the other shows **This event is full.** The seat count on the event shows 1 of 1 taken once the consumer has committed.

The seeded event is used up after one run. To repeat, create a fresh event with option B (the script does it) or `scripts/demo-down.sh --reset`.

### Option B: script, three users at the same instant (Local Demo)

The script signs in `demo`, `demo2` and `demo-admin` with the demo-only password-grant client `demo-seeder` (the same mechanism `seed.py` uses; it exists only in the Local Demo realm), creates a fresh capacity-1 event as `demo-admin`, releases all joins together from a barrier, then polls each user's status. It uses only the Python standard library and the edge (`http://localhost:3000`). Values default to the placeholders of `deploy/local-demo/.env.demo.example`; override with environment variables if you changed `.env.demo`.

Save as a scratch file outside the repository (for example `/tmp/last_seat.py`) and run `python3 /tmp/last_seat.py`:

```python
import json, os, threading, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

WEB = os.environ.get("DEMO_WEB", "http://localhost:3000")
KC = os.environ.get("DEMO_KC", "http://localhost:8181")
SECRET = os.environ.get("DEMO_SEEDER_CLIENT_SECRET", "demo-seeder-secret")
PASSWORD = os.environ.get("DEMO_USER_PASSWORD", "demo-password")
USERS = ["demo", "demo2", "demo-admin"]  # any valid token may join; demo-admin also creates events

def call(method, url, token=None, body=None, form=None):
    headers, data = {"Accept": "application/json"}, None
    if token: headers["Authorization"] = "Bearer " + token
    if body is not None: headers["Content-Type"], data = "application/json", json.dumps(body).encode()
    if form is not None: headers["Content-Type"], data = "application/x-www-form-urlencoded", urllib.parse.urlencode(form).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=data, method=method, headers=headers), timeout=30) as r:
            raw = r.read(); return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try: return e.code, (json.loads(raw) if raw else None)
        except ValueError: return e.code, None

def sign_in(name):
    _, body = call("POST", f"{KC}/realms/outdoor-trip/protocol/openid-connect/token", form={
        "grant_type": "password", "client_id": "demo-seeder", "client_secret": SECRET,
        "username": name, "password": PASSWORD, "scope": "openid profile email"})
    return body["access_token"]

tokens = {u: sign_in(u) for u in USERS}
stamp = lambda d: (datetime.now(timezone.utc) + d).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
trail = call("GET", f"{WEB}/api/trails")[1][0]["id"]
status, event = call("POST", f"{WEB}/api/group-events", tokens["demo-admin"], {
    "trailId": trail, "title": "Demo: Live last seat " + time.strftime("%H%M%S"), "description": "Created by the demo script.",
    "capacity": 1, "registrationOpensAt": stamp(timedelta(hours=-1)), "registrationClosesAt": stamp(timedelta(days=2)),
    "startsAt": stamp(timedelta(days=3)), "endsAt": stamp(timedelta(days=3, hours=4))})
assert status == 201, (status, event)
eid = event["id"]; print("event", eid, "capacity 1")

barrier, results = threading.Barrier(len(USERS)), {}
def join(u):
    barrier.wait()  # all threads start the request together
    t0 = time.time(); s, b = call("POST", f"{WEB}/api/group-events/{eid}/registrations", tokens[u])
    results[u] = (s, (b or {}).get("code") or (b or {}).get("status"), round((time.time() - t0) * 1000))
threads = [threading.Thread(target=join, args=(u,)) for u in USERS]
[t.start() for t in threads]; [t.join() for t in threads]
for u in USERS: print("join", u, results[u])

deadline = time.time() + 30
while time.time() < deadline:
    states = {u: call("GET", f"{WEB}/api/group-events/{eid}/registrations/me", tokens[u])[1]["status"] for u in USERS}
    if "QUEUED" not in states.values(): break
    time.sleep(1)
print("final status", states)
print("event seats_taken (persisted registeredCount):", call("GET", f"{WEB}/api/group-events/{eid}", tokens["demo"])[1]["registeredCount"])
```

Expected, by design (not an observed result): exactly one `202` and two `409 FULL`; the winner's status moves from `QUEUED` to `CONFIRMED`; the others read `NOT_REGISTERED`; `registeredCount` is `1`. The winner is whichever Redis script ran first and varies between runs. If you see anything else, say so, and show `GroupEventSeatStoreTests.twoHundredUsersCompeteForTenSeats` (section 9). The new event also appears in `/events` (title starts with `Demo: Live last seat`), so you can open it in the UI and show the participant side: the winner sees **You're registered.**

For a load-style version without the UI, the backend test with 200 users for 10 seats (real Redis in a container):

```bash
cd Project/Backend && mvn -pl activity-service test -Dtest='GroupEventSeatStoreTests#twoHundredUsersCompeteForTenSeats'
```

(Needs Docker; if `mvn` is not on the `PATH`, use the Maven the wrappers downloaded, see `CLAUDE.md`. Report the outcome as it is. The same behavior with the database in the loop: `GroupEventRegistrationConcurrencyTests.twoHundredUsersWhileTwoConsumersDrainConfirmExactlyCapacityAndLeakNothing`.)

### Option C: the existing harness (dev stack)

`Project/Frontend/e2e/group-events/run.mjs` scenario 3 ("Concurrent requests for the last seat": capacity 1, `E2E_USERS` throwaway users joining at once) is the harness version. As read on this branch, `createEvent` in `run.mjs` posts `POST /api/group-events` with the first throwaway user's token; because event creation is now admin-only, that call returns `403` unless that account holds the realm role `event-admin`. Check `git log` for the harness and the final verification report before relying on it. Command shape (from the file header and the integration runbook section 7):

```bash
cd Project/Frontend
export E2E_USER_PASSWORD='<throwaway password, 8+ characters>'
node e2e/group-events/run.mjs --only 3
```

---

## 7. Optional extras (only if asked, 1 minute each)

- **Refusals**: open `Demo: Registration opens soon`, `Demo: Registration closed`, `Demo: Cancelled hike`, press Register: each answers at admission (`409 NOT_OPEN`, `CLOSED`, `CANCELLED`) and changes nothing.
- **Authorization**: as `demo` (ordinary user), a `POST /api/group-events` returns `403`; as `demo-admin` it returns `201` (this is what the script does). Test: `GroupEventAdminControllerTests.createByAnOrdinaryUserIs403WithAGenericProblem`.
- **Failure recovery live (advanced; rehearse first)**: `docker compose ... pause redis` then try to Register: the API answers `503 REDIS_ADMISSION_UNAVAILABLE` and the UI says **We couldn't confirm your registration status.** (never failure, never success, never an automatic second join); `unpause` and use **Check status**. Always `unpause` afterwards. This mirrors `GroupEventAmbiguousAdmissionTests.realRedisPauseShowsTheTimedOutAdmissionStillExecutes`.

---

## 8. Pre-flight checklist (15 minutes before)

- [ ] Docker running; `docker compose ... ps` all healthy.
- [ ] `http://localhost:3000` loads; sign in as `demo` works; `/events` lists the `Demo:` events.
- [ ] `Demo: Sunday sunrise hike` shows **You're not registered for this event.** for `demo` (if a previous rehearsal registered you, cancel it first).
- [ ] `Demo: Single seat (capacity 1)` still has its seat, or the script (option B) has been run once and works.
- [ ] A private window ready for `demo2`.
- [ ] Devtools open on Network, filter `group-events`, "Preserve log" on.
- [ ] The final verification report is open in a tab; the architecture diagrams are open in another.
- [ ] Browser zoom large enough to read the panel text from the back of the room.

---

## 9. If something fails (fallback procedures)

Principle: do not improvise results. If the live system fails, say what failed, then show the recorded evidence or explain from the tests. Never claim a result you did not observe.

| Symptom | Likely cause | Action |
|---|---|---|
| `scripts/demo-up.sh` fails or a container is unhealthy | Docker memory, port in use, build error | `docker compose --env-file deploy/local-demo/.env.demo -f deploy/local-demo/docker-compose.demo.yml logs <service>`; free ports 3000 and 8181 or change them (before first start); otherwise switch to the recorded evidence below |
| Sign-in page error or redirect loop | Ports changed after the realm was imported | `scripts/demo-down.sh --reset`, then `scripts/demo-up.sh` (takes minutes: do it before the talk, not during) |
| `/events` shows "Events couldn't be loaded." | activity-service unhealthy (PostgreSQL or Redis down) | `... logs activity-service`; `... exec activity-service wget -q -O - http://127.0.0.1:8084/actuator/health`; restart only that service: `... restart activity-service` |
| Register stays on "Your request is being processed." | consumer not running, or Redis/PostgreSQL slow | This is the designed `processing-delayed` behavior after 60 s ("Still processing. This is taking longer than usual." with **Check again**): use it as the talking point (the request has not failed; the UI never claims failure here). Check `$C exec redis redis-cli XPENDING groupevent:registrations group-event-registration` and the service log |
| The seeded open events have closed (old volume) | seed times are relative to seeding | create a fresh event with the section 6 script, or `--reset` before the talk |
| Concurrency script fails before joining | token or event creation (`403`: not an admin; `401`: wrong secret) | check `.env.demo` values and override with the environment variables listed in the script; fall back to option A |
| Everything is down | no stack available | Present from the repository: `docs/architecture.md` diagrams; `docs/features/015-registration-technical-design.md` sequence diagram; and the tests. To run tests live, **backend** (needs Docker for Testcontainers): `cd Project/Backend && mvn -pl activity-service test -Dtest='GroupEventRegistrationRecoveryTests'`; **frontend**: `cd Project/Frontend && npm test -- registrationMachine`. Otherwise show the recorded output in the final verification report |

Recorded evidence to keep ready (produced before the demo, not during): the final verification report; the output of the activity-service test suite; the output of `npm test`; the output of the last `scripts/demo-up.sh` seed (it prints the `Demo:` events); screenshots of the registration panel states you want to show (processing, registered, full).

If a live Redis or PostgreSQL step fails, explain it from the design rather than around it: each failure window and its recovery is a table row in `docs/features/015-registration-technical-design.md` section 4, each with the test that proves it.
