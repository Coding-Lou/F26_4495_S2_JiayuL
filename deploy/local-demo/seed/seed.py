"""Local Demo example data, added through the product's own APIs.

Signs in as the demo user (password grant on the demo-only `demo-seeder`
client of the demo realm) and calls the same endpoints the browser calls,
through the edge, so every validation and ownership rule applies. Nothing is
written to a database directly; the one exception, Past Plans, is in
db/seed/past-plans.sql because the product cannot create a Plan in the past.

Runs once per demo volume (a marker in /state); each step also skips what
already exists, so a re-run after a failure does not duplicate data.

Group Events (FEATURE-015) are created as `demo-admin` (realm role
`event-admin`), also through the real API. That step is independent of the
marker and idempotent: events are matched by the fixed title prefix "Demo: "
through GET /api/group-events (all pages), and only the missing ones are
created, so it also completes a volume that was seeded before Group Events
existed. All waits are bounded.

Restore mode (`DEMO_RESTORE=1`, started by scripts/demo-restore.sh): puts the Group
Events back to their starting state between rehearsals without deleting anything.
Through the same product APIs it (1) cancels the registrations that `demo` and
`demo2` hold on the open examples (their own DELETE; the full example keeps both),
and (2) creates a fresh copy of any example whose time windows have passed or no
longer fit its purpose (an expired "open" event, a "not open yet" event that has
opened). Superseded copies are left as they are. Registrations of other accounts
are never touched; they are reported.
Python standard library only.
"""

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone

API = os.environ["API_BASE_URL"].rstrip("/")
MARKER = "/state/seeded"

QUARRY_ROCK = "11111111-1111-1111-1111-111111111111"
DOG_MOUNTAIN = "33333333-3333-3333-3333-333333333333"
GARIBALDI_LAKE = "66666666-6666-6666-6666-666666666666"

# Some recommended categories stay Missing, so Gear Readiness has something to show.
GEAR = [
    ("Trail runners", "FOOTWEAR", "Example item from the Local Demo setup."),
    ("20 L daypack", "BACKPACK", "Example item from the Local Demo setup."),
    ("Rain shell", "RAIN_GEAR", "Example item from the Local Demo setup."),
    ("Headlamp", "HEADLAMP", "Example item from the Local Demo setup."),
]


def request(method, path, token=None, body=None, form=None):
    headers = {"Accept": "application/json"}
    data = None
    if token:
        headers["Authorization"] = "Bearer " + token
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    if form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urllib.parse.urlencode(form).encode()
    url = path if path.startswith("http") else API + path
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return response.status, (json.loads(raw) if raw else None)


def wait_for(description, check, seconds=180):
    deadline = time.time() + seconds
    while True:
        try:
            check()
            return
        except (urllib.error.URLError, ConnectionError, OSError) as error:
            if time.time() > deadline:
                sys.exit(f"seed: {description} not reachable: {error}")
            time.sleep(3)


def sign_in(username=None):
    _, body = request("POST", os.environ["TOKEN_URL"], form={
        "grant_type": "password",
        "client_id": os.environ["SEEDER_CLIENT_ID"],
        "client_secret": os.environ["SEEDER_CLIENT_SECRET"],
        "username": username or os.environ["DEMO_USERNAME"],
        "password": os.environ["DEMO_USER_PASSWORD"],
        "scope": "openid profile email",
    })
    return body["access_token"]


def attempt(method, path, token=None, body=None):
    """Like request(), but an HTTP error answer is returned as (status, parsed body)."""
    try:
        return request(method, path, token, body)
    except urllib.error.HTTPError as error:
        raw = error.read()
        try:
            return error.code, (json.loads(raw) if raw else None)
        except ValueError:
            return error.code, None


def subject_of(token):
    payload = token.split(".")[1]
    payload += "=" * (-len(payload) % 4)
    return json.loads(base64.urlsafe_b64decode(payload))["sub"]


def seed_gear(token):
    _, items = request("GET", "/api/users/me/gear", token)
    owned = {item["name"] for item in items}
    for name, category, description in GEAR:
        if name not in owned:
            request("POST", "/api/users/me/gear", token,
                    {"name": name, "category": category, "description": description})
            print(f"seed: gear '{name}' ({category})")


def seed_upcoming_plan(token, today):
    trip_date = (today + timedelta(days=7)).isoformat()
    status, _ = request("POST", "/api/plans", token, {"trailId": DOG_MOUNTAIN, "tripDate": trip_date})
    print(f"seed: upcoming plan Dog Mountain {trip_date} ({'new' if status == 201 else 'existing'})")


def seed_memories(token, today):
    _, page = request("GET", "/api/memories?page=0&size=50", token)
    titles = {item["title"] for item in page["items"]}
    memories = [
        {
            # Same trail and date as the first Past Plan in past-plans.sql.
            "trailId": QUARRY_ROCK,
            "tripDate": (today - timedelta(days=10)).isoformat(),
            "title": "Morning at Quarry Rock",
            "story": "Example memory added by the Local Demo setup. "
                     "It is public, so it also appears under Community Memories in Discover.",
            "visibility": "PUBLIC",
        },
        {
            "trailId": GARIBALDI_LAKE,
            "tripDate": (today - timedelta(days=40)).isoformat(),
            "title": "Garibaldi Lake weekend",
            "story": "Example private memory added by the Local Demo setup.",
            "visibility": "PRIVATE",
        },
    ]
    for memory in memories:
        if memory["title"] not in titles:
            request("POST", "/api/memories", token, memory)
            print(f"seed: memory '{memory['title']}' ({memory['visibility']})")


# ---------------------------------------------------------------------------
# Group Events
# ---------------------------------------------------------------------------

EVENT_PREFIX = "Demo: "
POLL_SECONDS = 60


def utc(delta, hour=None):
    moment = datetime.now(timezone.utc) + delta
    if hour is not None:
        moment = moment.replace(hour=hour, minute=0)
    return moment.replace(second=0, microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")


def plus_hours(stamp, hours):
    moment = datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ") + timedelta(hours=hours)
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def event_plans():
    """The example events. Times are relative to the moment of seeding."""
    day = timedelta(days=1)
    soon = dict(opens=utc(-day), closes=utc(5 * day))
    return [
        dict(key="open-large", title=EVENT_PREFIX + "Sunday sunrise hike", capacity=20,
             description="Open for registration. Plenty of seats.",
             starts=utc(7 * day, 15), **soon),
        dict(key="open-social", title=EVENT_PREFIX + "Friendly lake-view walk", capacity=12,
             description="Open for registration. A relaxed group walk.",
             starts=utc(9 * day, 16), opens=utc(-day), closes=utc(7 * day)),
        dict(key="race-2", title=EVENT_PREFIX + "Last seats (capacity 2)", capacity=2,
             description="Two seats: sign in with demo and demo2 in two browsers and join at the same time.",
             starts=utc(8 * day, 15), **soon),
        dict(key="race-1", title=EVENT_PREFIX + "Single seat (capacity 1)", capacity=1,
             description="One seat only: exactly one person can win it.",
             starts=utc(10 * day, 15), **soon),
        dict(key="full", title=EVENT_PREFIX + "Full house (capacity 2)", capacity=2,
             description="Already full: both seats are taken by the demo accounts.",
             starts=utc(6 * day, 15), **soon),
        dict(key="not-open", title=EVENT_PREFIX + "Registration opens soon", capacity=10,
             description="Registration has not opened yet.",
             starts=utc(14 * day, 15), opens=utc(2 * day), closes=utc(12 * day)),
        dict(key="closed", title=EVENT_PREFIX + "Registration closed", capacity=10,
             description="The event is still ahead, but registration has closed.",
             starts=utc(3 * day, 15), opens=utc(-5 * day), closes=utc(-timedelta(hours=2))),
        dict(key="cancelled", title=EVENT_PREFIX + "Cancelled hike", capacity=10,
             description="Created, then cancelled by the organizer.",
             # The window must close before the start whatever the hour of seeding (utc(5 * day) alone
             # lands after a 15:00 UTC start when seeding in the afternoon).
             starts=utc(5 * day, 15), opens=utc(-day), closes=utc(4 * day)),
    ]


def list_events(token):
    """Every event (all pages, scope=all). Bounded: at most 40 pages of 50."""
    events = []
    for page in range(40):
        _, body = request("GET", f"/api/group-events?scope=all&size=50&page={page}", token)
        events.extend(body["items"])
        if page + 1 >= body["totalPages"]:
            return events
    sys.exit("seed: more than 2000 Group Events; refusing to continue")


def wait_for_registration(event_id, username, token):
    """Poll the caller's own status until CONFIRMED (bounded)."""
    deadline = time.time() + POLL_SECONDS
    while time.time() < deadline:
        _, state = request("GET", f"/api/group-events/{event_id}/registrations/me", token)
        if state["status"] == "CONFIRMED":
            return
        if state["status"] in ("FAILED", "REVIEW", "WAITLISTED"):
            sys.exit(f"seed: registration of {username} ended as {state['status']} "
                     f"({state.get('reason')})")
        time.sleep(1)
    sys.exit(f"seed: registration of {username} not confirmed within {POLL_SECONDS} s "
             "(is the activity-service registration poller running?)")


def fill_event(event, usernames):
    for username in usernames:
        token = sign_in(username)
        event_id = event["id"]
        _, state = request("GET", f"/api/group-events/{event_id}/registrations/me", token)
        if state["status"] == "NOT_REGISTERED" or state["status"] == "FAILED":
            status, _ = attempt("POST", f"/api/group-events/{event_id}/registrations", token)
            if status == 409:
                print(f"seed: '{event['title']}' is already full ({username} not added)")
                continue
            if status not in (200, 202):
                sys.exit(f"seed: joining '{event['title']}' as {username} answered {status}")
        wait_for_registration(event_id, username, token)
        print(f"seed: {username} confirmed on '{event['title']}'")


def parse_time(value):
    return datetime.strptime(value[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)


def fits_purpose(plan, event, now):
    """Is this existing event still a good example of its kind?"""
    if plan["key"] == "cancelled":
        return event["status"] == "CANCELLED"
    if event["status"] != "OPEN" or parse_time(event["startsAt"]) <= now:
        return False
    opens, closes = parse_time(event["registrationOpensAt"]), parse_time(event["registrationClosesAt"])
    if plan["key"] == "not-open":
        return opens > now
    if plan["key"] == "closed":
        return closes <= now
    return opens <= now < closes


def pick_usable(plan, events):
    """The newest existing event with this title that still fits its purpose, or None."""
    now = datetime.now(timezone.utc)
    candidates = [event for event in events
                  if event["title"] == plan["title"] and fits_purpose(plan, event, now)]
    return max(candidates, key=lambda event: event["createdAt"]) if candidates else None


def restore_registrations(events):
    """Cancel the demo users' own registrations on the open examples (not on 'full')."""
    others = []
    for key, event in events.items():
        if key in ("full", "cancelled", "not-open", "closed"):
            continue
        for username in (os.environ["DEMO_USERNAME"], os.environ.get("DEMO2_USERNAME", "demo2")):
            token = sign_in(username)
            event_id = event["id"]
            deadline = time.time() + 10
            while True:  # a request still QUEUED cannot be cancelled: wait for the outcome
                _, state = request("GET", f"/api/group-events/{event_id}/registrations/me", token)
                if state["status"] != "QUEUED" or time.time() > deadline:
                    break
                time.sleep(1)
            if state["status"] in ("CONFIRMED", "PENDING"):
                request("DELETE", f"/api/group-events/{event_id}/registrations", token)
                print(f"seed: released {username}'s seat on '{event['title']}'")
        time.sleep(2)  # the persisted count catches up about a second later
        _, now = request("GET", f"/api/group-events/{event['id']}", sign_in(os.environ["DEMO_USERNAME"]))
        if now["registeredCount"] != 0:
            others.append(f"'{event['title']}' still shows {now['registeredCount']} registered")
    if others:
        print("seed: NOTE, other accounts hold seats (never touched by restore): " + "; ".join(others))


# ---------------------------------------------------------------------------
# Homepage adventures (public discovery demo)
# ---------------------------------------------------------------------------
# Five demonstration events for the homepage "Upcoming adventures" section, created through the real
# admin API like every other event. They are local demonstration records, not real public events.
# Identified by their exact titles (the frontend presentation map keys on the same titles). Idempotent:
# an existing, still-usable event with the title is kept; otherwise a new one is created with dates
# derived from the intended local time (America/Vancouver) and rolled forward by whole weeks when the
# intended date has passed, so the data can be regenerated at any time. Deep Cove is filled to capacity
# through genuine joins (no counters are edited).
HOME_EVENTS = [
    dict(title="Stawamus Chief Summit Hike", capacity=10, trail="Stawamus Chief", base=(2026, 12, 5, 9, 0), hours=6,
         description="A rewarding group hike with panoramic views of Howe Sound and the surrounding coastal mountains."),
    # No catalog trail exists for the next three places: the nearest available trail is the required association.
    dict(title="Lynn Canyon Forest Escape", capacity=15, trail="Dog Mountain", base=(2026, 12, 6, 10, 0), hours=3,
         description="Explore peaceful rainforest trails, waterfalls and the iconic suspension bridge."),
    dict(title="Burnaby Mountain Sunset Walk", capacity=20, trail="Quarry Rock", base=(2026, 12, 12, 15, 0), hours=2.5,
         description="An easy afternoon walk with scenic viewpoints, photography opportunities and sunset views."),
    dict(title="Buntzen Lake Adventure", capacity=12, trail="Dog Mountain", base=(2026, 12, 13, 9, 30), hours=4,
         description="A scenic lakeside adventure through evergreen forests and mountain landscapes."),
    dict(title="Deep Cove Coastal Hike", capacity=8, trail="Quarry Rock", base=(2026, 12, 19, 10, 0), hours=3, fill=True,
         description="Discover coastal forest trails and beautiful views over the waters of Indian Arm."),
]
GUEST_USERS = [f"demo-guest-{n}" for n in range(1, 7)]


def _nth_sunday(year, month, n):
    first = date(year, month, 1)
    return date(year, month, 1 + (6 - first.weekday()) % 7 + 7 * (n - 1))


def vancouver_to_utc(year, month, day, hour, minute):
    """America/Vancouver wall-clock time to UTC (PST UTC-8; PDT UTC-7 from the second Sunday of March
    02:00 to the first Sunday of November 02:00). Computed here because the seed image has no tz database."""
    local = datetime(year, month, day, hour, minute)
    dst_start = datetime.combine(_nth_sunday(year, 3, 2), datetime.min.time()) + timedelta(hours=2)
    dst_end = datetime.combine(_nth_sunday(year, 11, 1), datetime.min.time()) + timedelta(hours=2)
    offset = 7 if dst_start <= local < dst_end else 8
    return (local + timedelta(hours=offset)).replace(tzinfo=timezone.utc)


def stamp(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def home_event_start(base, now):
    """The intended local start, moved forward by whole weeks until it is at least 36 hours away."""
    year, month, day, hour, minute = base
    local_day = date(year, month, day)
    start = vancouver_to_utc(local_day.year, local_day.month, local_day.day, hour, minute)
    while start < now + timedelta(hours=36):
        local_day += timedelta(days=7)
        start = vancouver_to_utc(local_day.year, local_day.month, local_day.day, hour, minute)
    return start


def keycloak_admin():
    """(base URL, admin bearer token) for the demo realm's Keycloak admin API, or None when the
    admin settings are not in the environment or Keycloak cannot be reached."""
    base = os.environ.get("KEYCLOAK_INTERNAL_URL", "").rstrip("/")
    admin_user, admin_pass = os.environ.get("KEYCLOAK_ADMIN"), os.environ.get("KEYCLOAK_ADMIN_PASSWORD")
    if not (base and admin_user and admin_pass):
        return None
    try:
        _, token = request("POST", f"{base}/realms/master/protocol/openid-connect/token", form={
            "grant_type": "password", "client_id": "admin-cli", "username": admin_user, "password": admin_pass})
        return base, token["access_token"]
    except (urllib.error.URLError, KeyError):
        return None


def ensure_demo_admin():
    """Upgrades a demo realm imported before Group Events existed, in place and without deleting anything:
    the realm role `event-admin` and the organizer user `demo-admin` holding it (the realm import runs only
    once per volume, so an old volume lacks both). Idempotent; a current realm is left unchanged."""
    admin = keycloak_admin()
    if admin is None:
        return
    base, bearer = admin
    realm = f"{base}/admin/realms/outdoor-trip"
    role_name = os.environ.get("ACTIVITY_ADMIN_ROLE", "event-admin")
    name = os.environ.get("DEMO_ADMIN_USERNAME", "demo-admin")
    try:
        status, role = attempt("GET", f"{realm}/roles/{role_name}", bearer)
        if status == 404:
            request("POST", f"{realm}/roles", bearer, {"name": role_name, "description": "May create and cancel Group Events (Local Demo organizer)."})
            _, role = request("GET", f"{realm}/roles/{role_name}", bearer)
            print(f"seed: created realm role {role_name} (this demo realm predates Group Events)")
        _, users = request("GET", f"{realm}/users?username={name}&exact=true", bearer)
        if not users:
            request("POST", f"{realm}/users", bearer, {
                "username": name, "email": f"{name}@example.com", "firstName": "Demo", "lastName": "Organizer",
                "enabled": True, "emailVerified": True,
                "credentials": [{"type": "password", "value": os.environ["DEMO_USER_PASSWORD"], "temporary": False}]})
            _, users = request("GET", f"{realm}/users?username={name}&exact=true", bearer)
            print(f"seed: created organizer account {name}")
        user_id = users[0]["id"]
        _, held = request("GET", f"{realm}/users/{user_id}/role-mappings/realm", bearer)
        if not any(r["name"] == role_name for r in held):
            request("POST", f"{realm}/users/{user_id}/role-mappings/realm", bearer, [role])
            print(f"seed: gave {name} the realm role {role_name}")
    except (urllib.error.URLError, KeyError) as error:
        print(f"seed: WARNING: could not prepare the organizer account ({error})")


def ensure_guest_users():
    """The extra participants that fill the full example: created idempotently in the demo realm through
    Keycloak's admin API (credentials come from the environment). Returns the usernames that exist."""
    admin = keycloak_admin()
    if admin is None:
        print("seed: WARNING: no Keycloak admin access; the guest participants were not created")
        return []
    base, bearer = admin
    try:
        present = []
        for name in GUEST_USERS:
            _, found = request("GET", f"{base}/admin/realms/outdoor-trip/users?username={name}&exact=true", bearer)
            if not found:
                request("POST", f"{base}/admin/realms/outdoor-trip/users", bearer, {
                    "username": name, "email": f"{name}@example.test", "firstName": "Demo", "lastName": "Guest",
                    "enabled": True, "emailVerified": True,
                    "credentials": [{"type": "password", "value": os.environ["DEMO_USER_PASSWORD"], "temporary": False}]})
                print(f"seed: created participant {name}")
            present.append(name)
        return present
    except (urllib.error.URLError, KeyError) as error:
        print(f"seed: WARNING: could not create the guest participants ({error})")
        return []


def seed_homepage_events(admin, trails, events, restore):
    by_name = {trail["name"]: trail for trail in trails}
    now = datetime.now(timezone.utc)
    result = {}
    for plan in HOME_EVENTS:
        event = pick_usable({"key": "home-open", "title": plan["title"]}, events)
        if event is None:
            trail = by_name.get(plan["trail"]) or trails[0]
            start = home_event_start(plan["base"], now)
            _, event = request("POST", "/api/group-events", admin, {
                "trailId": trail["id"], "title": plan["title"], "description": plan["description"],
                "capacity": plan["capacity"],
                "registrationOpensAt": stamp(now - timedelta(days=1)),
                "registrationClosesAt": stamp(start - timedelta(hours=2)),
                "startsAt": stamp(start), "endsAt": stamp(start + timedelta(hours=plan["hours"])),
            })
            print(f"seed: homepage event '{plan['title']}' starts {event['startsAt']} (trail {trail['name']})")
        else:
            print(f"seed: homepage event '{plan['title']}' already exists")
        result[plan["title"]] = event

    guests = ensure_guest_users()
    usernames = [os.environ["DEMO_USERNAME"], os.environ.get("DEMO2_USERNAME", "demo2")] + guests
    for plan in HOME_EVENTS:
        event = result[plan["title"]]
        if plan.get("fill"):
            fill_event(event, usernames[:plan["capacity"]])
            if len(usernames) < plan["capacity"]:
                print(f"seed: WARNING: only {len(usernames)} participants available; '{plan['title']}' is not full")
        elif restore:
            for username in (os.environ["DEMO_USERNAME"], os.environ.get("DEMO2_USERNAME", "demo2")):
                token = sign_in(username)
                _, state = request("GET", f"/api/group-events/{event['id']}/registrations/me", token)
                if state["status"] in ("CONFIRMED", "PENDING"):
                    request("DELETE", f"/api/group-events/{event['id']}/registrations", token)
                    print(f"seed: released {username}'s seat on '{plan['title']}'")
    return result


def seed_group_events(restore=False):
    admin_name = os.environ.get("DEMO_ADMIN_USERNAME", "demo-admin")
    ensure_demo_admin()
    try:
        admin = sign_in(admin_name)
    except urllib.error.HTTPError as error:
        print(f"seed: WARNING: could not sign in as {admin_name} ({error.code}); Group Events were "
              "not added (the realm upgrade needs the Keycloak admin settings in .env.demo; "
              "otherwise scripts/demo-down.sh --reset and scripts/demo-up.sh).")
        return

    # The service may still be starting behind the edge: bounded wait for a readable list.
    wait_for("activity-service", lambda: request("GET", "/api/group-events?size=1", admin))

    catalog = request("GET", "/api/trails")[1]
    if not catalog:
        sys.exit("seed: the trail catalog is empty; cannot place Group Events on a trail")
    trails = sorted(catalog, key=lambda trail: trail["name"])

    every_event = list_events(admin)
    all_events = [event for event in every_event if event["title"].startswith(EVENT_PREFIX)]
    created = {}
    for index, plan in enumerate(event_plans()):
        event = pick_usable(plan, all_events)
        if event is None:
            trail = trails[index % len(trails)]
            _, event = request("POST", "/api/group-events", admin, {
                "trailId": trail["id"],
                "title": plan["title"],
                "description": plan["description"] + " (Local Demo example data.)",
                "capacity": plan["capacity"],
                "registrationOpensAt": plan["opens"],
                "registrationClosesAt": plan["closes"],
                "startsAt": plan["starts"],
                "endsAt": plus_hours(plan["starts"], 4),
            })
            print(f"seed: group event '{plan['title']}' on {trail['name']}")
        else:
            print(f"seed: group event '{plan['title']}' already exists")
        created[plan["key"]] = event

    # Cancel (idempotent; an existing but not yet cancelled one is finished too).
    cancelled = created["cancelled"]
    if cancelled.get("status") != "CANCELLED":
        status, _ = request("POST", f"/api/group-events/{cancelled['id']}/cancel", admin)
        print(f"seed: cancelled '{cancelled['title']}' ({status})")

    if restore:
        restore_registrations(created)

    # Fill the full event with the two demo users, through the real join endpoint.
    fill_event(created["full"], [os.environ["DEMO_USERNAME"], os.environ.get("DEMO2_USERNAME", "demo2")])

    seed_homepage_events(admin, trails, every_event, restore)


def main():
    wait_for("API", lambda: request("GET", "/api/trails"))
    wait_for("Keycloak", sign_in)
    today = date.today()

    restore = os.environ.get("DEMO_RESTORE") == "1"
    try:
        if restore:
            print("seed: restore mode, Group Events only")
        elif os.path.exists(MARKER):
            print("seed: gear, plans and memories already added on this demo volume")
        else:
            token = sign_in()
            print(f"seed: signed in as {os.environ['DEMO_USERNAME']} (subject {subject_of(token)})")
            seed_gear(token)
            seed_upcoming_plan(token, today)
            seed_memories(token, today)
            with open(MARKER, "w") as marker:
                marker.write(today.isoformat() + "\n")

        # Independent of the marker and idempotent (title prefix "Demo: ").
        seed_group_events(restore)
    except urllib.error.HTTPError as error:
        sys.exit(f"seed: {error.code} from {error.url}: {error.read().decode(errors='replace')[:500]}")

    print("seed: done")


if __name__ == "__main__":
    main()
