# Live Demo Runbook
**Outdoor Trip Companion · Jiayu Lou · CSIS 4495**

| Defense clock | Segment | Duration |
|---|---|---:|
| 0:00–4:30 | Slides 1–8. Switch to browser after slide 8. | 4:30 |
| 4:30–10:00 | Live product tour | 5:30 |
| 10:00–15:00 | Live booking engineering demo | 5:00 |
| 15:00–18:00 | Instructor questions and requested feature checks | 3:00 |

## Prepare the isolated local stack

Use Java 21 and Maven for the tests. Install Git, Docker Desktop with Compose v2, Python 3, and a browser. Give Docker about 8 GiB or more. Reserve 20 minutes for an initial build, realm import and seed, and rehearse before grading. If Keycloak restarts during the seed, wait for it to become healthy and rerun `./scripts/demo-up.sh` with the same project name. The seed recognizes existing fixtures.

A separate project name gives the demo its own data. The browser ports below can run beside the usual 3000/8181 environment. Use a disposable checkout on `main`. These commands assume this checkout has no existing `.env.demo`. Keep mock provider values and the local demo accounts out of any external deployment.

```sh
git clone --branch main https://github.com/Coding-Lou/F26_4495_S2_JiayuL.git outdoor-defense
cd outdoor-defense
git rev-parse --short HEAD
test ! -e deploy/local-demo/.env.demo && cp deploy/local-demo/.env.demo.example deploy/local-demo/.env.demo
```

Set these values in `deploy/local-demo/.env.demo` before the first start. They are also used by the harness below.

```text
DEMO_WEB_PORT=3300
DEMO_KEYCLOAK_PORT=8381
WEATHER_BASE_URL=http://external-mocks:8090
IMAGE_TAG=defense-9d4b42c
```

```sh
export COMPOSE_PROJECT_NAME=outdoor-defense
./scripts/demo-up.sh --build
./scripts/demo-verify.sh
(cd Project/Backend && mvn -pl activity-service -Dtest=GroupEventRegistrationConcurrencyTests test)
```

Bookmark `http://localhost:3300/`, `/home`, `/events`, `/events/mine`, `/plans`, and `/memories` on that origin. Preopen a normal browser signed in as `demo` and a private window signed out. Keep an authenticated backup tab ready in case the sign-in return fails. The shared local-only demo password is `demo-password`. Use `demo2` for the event sign-in return. Set the planner to the local intent mock and sample weather. Open the recorded S02 `report.html`, the slide PDF, and the relevant source files in case a live step fails.

## Product tour (5:30)

| Offset | Page and action | Expected behavior and line to say | Fallback |
|---|---|---|---|
| 0:00–0:40 | Open `/` in the signed-out window. Scroll to Upcoming adventures. Show Events navigation. Switch to the signed-in `demo` window for the planner. | Visitors can browse public trails and events. “I can explore before I sign in. My saved trips and gear are personal.” | Start on `/events` or use slide 3. |
| 0:40–1:40 | At `/home`, set **Trip date → Tomorrow** and **Starting point → Use Vancouver**. Ask “a moderate hike with a lake view, around three hours.” Select a suggested trail and open Trip Preparation. | The planner ranks matching trails. Preparation shows trail requirements. “The planner pulls preferences from my request, then the application ranks candidates. This local run uses sample provider responses.” | Use a curated trail from Discover or reopen a previously prepared trail tab. |
| 1:40–2:40 | In Trip Preparation, open Gear Studio. Equip an owned item and press **Finish preparation**. Open `/plans`. | The checklist changes, the avatar shows supported equipped items, and the saved Plan appears. “I can see what I have, what’s missing, and what I chose to pack.” | If WebGL fails, show the list. If the save fails, show the seeded upcoming Plan and calendar. |
| 2:40–3:30 | In the public window, scroll to Discover, pan the map, and select one marker. Return to the signed-in window and open `/memories`. Open a seeded journal entry or show **Add memory** on an eligible past Plan. | Selecting a marker shows a trail. The journal displays a past trip. “This is a sample trail catalog. After a trip I can keep a private memory or choose to share it.” | Choose a trail from the list if map tiles fail. Show the past Plan or a seeded Memory. |
| 3:30–4:25 | From public Upcoming adventures or `/events`, open **Demo: Sunday sunrise hike**. Check the count shown. Click **Join event**, sign in as `demo2`, press **Register for this event**. | Login returns to the same event. The panel may show processing briefly, then registered. “The count on this page can lag. The status tells me whether my registration has been confirmed.” | Use **Demo: Friendly lake-view walk** if dates or capacity prevent a join. Refresh My Events if processing continues after 10 seconds. |
| 4:25–5:30 | Open Events → My Events. Find the confirmed record. Open its event detail, click **Cancel registration**, confirm, and verify the status changes. | A participant can cancel their own confirmed registration. “The cancellation returns the seat through the booking workflow.” | Show the seeded **Demo: Full house** listing and explain cancellation without using the last-seat presentation fixture. If cancellation fails, read the current status and move on. |

### Feature checks if requested

- **Account and gear**: Sign in, reopen the protected view, then use My Gear to add or edit a throwaway item and remove it.
- **Plans and calendar**: Show Upcoming, Past, monthly selection, Plan details and gear. Use a disposable Plan if asked to demonstrate deletion.
- **Memory and Community**: Create from an eligible past Plan or the journal, add a photo, preview the private entry, and share only a throwaway memory. Public Discover can show community memories for its trail.
- **Organizer and eligibility**: Use the demo organizer API with the `event-admin` account. Seeded closed, not-yet-open, full and cancelled events show separate outcomes. Show the role check in `SecurityConfig` if asked.
- **Recovery**: Use the recorded S05 report to discuss reclaiming pending entries. Label it “recorded local test.”

## Backend engineering demo (5:00)

| Offset | On screen | Expected behavior and line to say | Fallback |
|---|---|---|---|
| 0:00–0:25 | Show the invariant `confirmed = seats_taken ≤ capacity` after settlement. Open slides 5–6 or their PDF. | “The stores tell me how many seats are taken before and after the burst.” | Show the Before block from the last successful local transcript. |
| 0:25–2:05 | Tell the six-step story below, using the two slides. | Advance through each numbered diagram. Spend a little more time on the crash window and on where requests wait. | Use the static PDF and point at each row. |
| 2:05–3:20 | Run `python3 /tmp/last-seat.py`. Point to Before, all response lines, per-user final status, and After. | Expect 3 requests, 1 queued then confirmed, 2 FULL, 1 confirmed row, 0 Redis seats, 0 oversold. Read the actual numbers aloud. | If output differs, show what happened. The recorded S02 verifier is a fallback. |
| 3:20–4:20 | Open `admit-group-event.lua`, `GroupEventRepository.tryReserveSeat`, and `RegistrationFulfillmentService.fulfill`. | Point at DECR/SADD/XADD. Then point at the transaction and the guarded update. | Open Appendix A or B. |
| 4:20–5:00 | Show the targeted test output already captured during preflight. Point to the latch, 10/190 outcomes, final database count and pending check. | “The tests check real PostgreSQL and Redis state after concurrent writes.” | Open Appendix C. |

### Six-step story (1:40)

1. **The race (15s).** “Start with one seat. Imagine two visitors pressing Register together. Each request checks the same count and sees one before either request writes. If both trust that earlier read, both can create a booking.”
2. **Database rules (15s).** “We need two different safeguards. A partial unique index prevents the same user from holding two active rows for one event. A check constraint keeps the event counter between zero and capacity. Two different users can still act on the same old read.”
3. **One transaction (20s).** “Imagine two separate commits: the first saves the registration, then the app stops before the second increments the count. Each individual fact may pass its own checks, but the records disagree. The real transaction saves a pending row, increments the event counter only when eligible, and confirms. If claiming the seat fails, the insert rolls back.”
4. **The hot row (15s).** “A database-only design can be correct and still make requests wait. A crowd joining one event all tries to update the same row. PostgreSQL serializes those updates and rechecks capacity. The repository explains this mechanism. It does not contain a controlled before-and-after latency comparison.”
5. **Redis admission (15s).** “We move the first decision to Redis. A Lua script checks the event and the remaining count atomically. It can refuse a full event before that request reaches the database write path. This counter is temporary admission state.”
6. **Redis Stream (20s).** “An admitted request still needs a database record. In the same Lua call, we reserve the slot and append a Stream entry. The API says QUEUED. The consumer commits the PostgreSQL transaction and then acknowledges the entry. If the consumer stops before acknowledging, pending work can be reclaimed. The browser polls for CONFIRMED.”

*History and evidence.* The Git history starts with a modular Spring Boot backend. The early booking path was a synchronous flow in the Activity Service, not a monolithic version of the entire product. See migration commits `08e1c68` and `268d12c`, the synchronous `TransactionTemplate` in `f5198ea`, Redis admission `9becf0a`, and the mature Stream fulfilment path `3b7cd96`. The stale read and the crash between two hypothetical commits explain the rationale. Treat them as teaching examples. See also `docs/engineering-decisions.md` D3–D4.

## Local last-seat harness

Save the following block as `/tmp/last-seat.py`. It is adapted from repository `docs/demo-runbook.md` §6 option B and scoped to the named local stack and standard demo accounts. Each run creates a fresh event. No load tool targets an external environment. To stop afterward, run `COMPOSE_PROJECT_NAME=outdoor-defense ./scripts/demo-down.sh` from the same checkout. This keeps the demo data.


**Rehearsal evidence on main.** The demo rebuilt and seeded after a retry, and its smoke test passed 20/20. In the last-seat rehearsal, 3 requests produced 1 queued and subsequently confirmed booking, 2 FULL responses, 1 confirmed PostgreSQL row, 0 Redis seats remaining and 0 oversold seats. The harness prints live values each time. If the database enters recovery or sign-in briefly returns an error, wait for the local health checks to recover and rerun the fresh-event harness.

```python
import json, subprocess, threading, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone

WEB = "http://localhost:3300"
KC = "http://localhost:8381"
SECRET = "demo-seeder-secret"
PASSWORD = "demo-password"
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
    status, body = call("POST", f"{KC}/realms/outdoor-trip/protocol/openid-connect/token", form={
        "grant_type": "password", "client_id": "demo-seeder", "client_secret": SECRET,
        "username": name, "password": PASSWORD, "scope": "openid profile email"})
    assert status == 200 and "access_token" in body, (name, status, body.get("error"))
    return body["access_token"]

tokens = {u: sign_in(u) for u in USERS}
stamp = lambda d: (datetime.now(timezone.utc) + d).replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
status, events = call("GET", f"{WEB}/api/group-events?size=50")
assert status == 200, (status, events)
trail = next(item["trailId"] for item in events["items"]
             if item["title"] == "Demo: Sunday sunrise hike")
status, event = call("POST", f"{WEB}/api/group-events", tokens["demo-admin"], {
    "trailId": trail, "title": "Demo: Live last seat " + time.strftime("%H%M%S"), "description": "Created by the demo script.",
    "capacity": 1, "registrationOpensAt": stamp(timedelta(hours=-1)), "registrationClosesAt": stamp(timedelta(days=2)),
    "startsAt": stamp(timedelta(days=3)), "endsAt": stamp(timedelta(days=3, hours=4))})
assert status == 201, (status, event)
eid = event["id"]

def observe():
    # Read the isolated Compose project's authoritative stores.
    from uuid import UUID
    assert str(UUID(eid)) == eid
    sql = ("SELECT capacity,seats_taken,(SELECT count(*) "
           "FROM event_registrations WHERE event_id = g.id AND status='CONFIRMED') "
           f"FROM group_events g WHERE id='{eid}'")
    db = subprocess.check_output([
        "docker", "exec", "outdoor-defense-postgres-1", "psql",
        "-U", "outdoor", "-d", "activity_db", "-Atc", sql
    ], text=True).strip()
    remaining = subprocess.check_output([
        "docker", "exec", "outdoor-defense-redis-1", "redis-cli",
        "GET", f"groupevent:{eid}:seats"
    ], text=True).strip()
    capacity, seats_taken, confirmed = map(int, db.split("|"))
    return {"capacity": capacity, "seats_taken": seats_taken,
            "confirmed": confirmed, "remaining_redis": int(remaining),
            "oversold": max(0, confirmed - capacity, seats_taken - capacity)}

print(f"Event {eid}. Open {WEB}/events/{eid}")
print("Before:", observe(), flush=True)

barrier, results = threading.Barrier(len(USERS)), {}
def join(u):
    barrier.wait()  # all threads start the request together
    t0 = time.time(); s, b = call("POST", f"{WEB}/api/group-events/{eid}/registrations", tokens[u])
    results[u] = (s, (b or {}).get("code") or (b or {}).get("status"), round((time.time() - t0) * 1000))
threads = [threading.Thread(target=join, args=(u,)) for u in USERS]
[t.start() for t in threads]; [t.join() for t in threads]
for u in USERS: print("join", u, results.get(u))

deadline = time.time() + 30
while time.time() < deadline:
    states = {u: call("GET", f"{WEB}/api/group-events/{eid}/registrations/me", tokens[u])[1]["status"] for u in USERS}
    if "QUEUED" not in states.values(): break
    time.sleep(1)
print("final status", states)
final = observe()
codes = [(status, label) for status, label, _ in results.values()]
admitted, rejected = codes.count((202, "QUEUED")), codes.count((409, "FULL"))
print("Requests:", len(USERS), "queued:", admitted, "full:", rejected,
      "other:", len(USERS) - admitted - rejected)
print("After:", final)
ok = (admitted == 1 and rejected == 2 and list(states.values()).count("CONFIRMED") == 1
      and final == {"capacity": 1, "seats_taken": 1, "confirmed": 1,
                    "remaining_redis": 0, "oversold": 0})
print("INVARIANT:", "PASS" if ok else "CHECK RESULTS")
raise SystemExit(0 if ok else 1)
```
