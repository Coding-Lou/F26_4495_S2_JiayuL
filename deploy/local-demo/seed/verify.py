"""Local Demo smoke test of Group Events, through the edge, as the real demo accounts.

Run by scripts/demo-verify.sh. It uses only the product's APIs (the same calls the
browser makes) and leaves the demo as it found it: every registration it makes it
cancels again, and it creates no events. Python standard library only.

Exit status 0 only when every check passed.
"""

import json
import os
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

API = os.environ["API_BASE_URL"].rstrip("/")
PREFIX = "Demo: "
results = []


def call(method, path, token=None, body=None, form=None):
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
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, (json.loads(raw) if raw else None)
        except ValueError:
            return e.code, None


def token_for(username):
    _, body = call("POST", os.environ["TOKEN_URL"], form={
        "grant_type": "password", "client_id": os.environ["SEEDER_CLIENT_ID"],
        "client_secret": os.environ["SEEDER_CLIENT_SECRET"], "username": username,
        "password": os.environ["DEMO_USER_PASSWORD"], "scope": "openid profile email"})
    return body["access_token"]


def check(name, ok, detail=""):
    results.append(ok)
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else f"   [{detail}]"))


def wait_status(event, token, wanted, seconds=45):
    deadline = time.time() + seconds
    state = None
    while time.time() < deadline:
        _, state = call("GET", f"/api/group-events/{event}/registrations/me", token)
        if state["status"] in wanted:
            return state
        time.sleep(1)
    return state


def main():
    demo, demo2, admin = token_for("demo"), token_for("demo2"), token_for("demo-admin")

    # --- discovery and detail ------------------------------------------------
    s, page = call("GET", "/api/group-events?scope=all&size=50", demo)
    items = list((page or {}).get("items", []))
    for number in range(1, (page or {}).get("totalPages", 1)):  # every page: other tools add events too
        items += (call("GET", f"/api/group-events?scope=all&size=50&page={number}", demo)[1] or {}).get("items", [])
    events = {e["title"]: e for e in items if e["title"].startswith(PREFIX)}
    check("discovery: the example events are listed", s == 200 and len(events) >= 8, f"{s} {len(events)}")
    sun = events.get(PREFIX + "Sunday sunrise hike")
    if sun is None:
        print("FAIL  the open example event is missing; run scripts/demo-up.sh first")
        return 1
    s, detail = call("GET", f"/api/group-events/{sun['id']}", demo)
    check("detail: the event opens with its capacity and count", s == 200 and detail["capacity"] == 20, detail)
    s, _ = call("GET", "/api/group-events")
    check("no token: the event list is public (200)", s == 200, s)
    s, _ = call("GET", "/api/group-events/registrations/me")
    check("no token: my registrations -> 401", s == 401, s)

    # --- registration lifecycle ---------------------------------------------
    sid = sun["id"]
    before = call("GET", f"/api/group-events/{sid}", demo)[1]["registeredCount"]
    s, body = call("POST", f"/api/group-events/{sid}/registrations", demo)
    check("join -> 202 QUEUED (accepted for processing, not registered)",
          s == 202 and body["status"] == "QUEUED", f"{s} {body}")
    state = wait_status(sid, demo, {"CONFIRMED", "FAILED"})
    check("registration is fulfilled to CONFIRMED", state["status"] == "CONFIRMED", state)
    s, again = call("POST", f"/api/group-events/{sid}/registrations", demo)
    check("duplicate join -> 200 with the existing registration (no second seat)",
          s == 200 and again["status"] == "CONFIRMED", f"{s} {again}")
    _, mine = call("GET", "/api/group-events/registrations/me?scope=all&size=50", demo)
    check("My events lists it as CONFIRMED", any(
        r["eventId"] == sid and r["registrationStatus"] == "CONFIRMED" for r in mine["items"]), mine)
    time.sleep(2)
    mid = call("GET", f"/api/group-events/{sid}", demo)[1]["registeredCount"]
    check("persisted count rose by exactly one", mid == before + 1, f"{before}->{mid}")
    s, _ = call("DELETE", f"/api/group-events/{sid}/registrations", demo)
    check("cancel -> 204", s == 204, s)
    _, st = call("GET", f"/api/group-events/{sid}/registrations/me", demo)
    check("after cancel the status is not CONFIRMED", st["status"] != "CONFIRMED", st)
    time.sleep(2)
    after = call("GET", f"/api/group-events/{sid}", demo)[1]["registeredCount"]
    check("the seat came back", after == before, f"{before}->{after}")

    # --- ineligible events: refused at admission -----------------------------
    for title, code in (("Registration closed", "CLOSED"), ("Registration opens soon", "NOT_OPEN"),
                        ("Cancelled hike", "CANCELLED")):
        ev = events.get(PREFIX + title)
        s, body = call("POST", f"/api/group-events/{ev['id']}/registrations", demo)
        check(f"'{title}' -> 409 {code}", s == 409 and (body or {}).get("code") == code, f"{s} {body}")
    full = events.get(PREFIX + "Full house (capacity 2)")
    s, body = call("POST", f"/api/group-events/{full['id']}/registrations", admin)
    check("full event refuses a third person -> 409 FULL", s == 409 and (body or {}).get("code") == "FULL",
          f"{s} {body}")

    # --- two people, one seat, at the same time -----------------------------
    one = events.get(PREFIX + "Single seat (capacity 1)")
    answers = {}

    def join(name, tok):
        answers[name] = call("POST", f"/api/group-events/{one['id']}/registrations", tok)[0]
    threads = [threading.Thread(target=join, args=(n, t)) for n, t in (("demo", demo), ("demo2", demo2))]
    [t.start() for t in threads]
    [t.join() for t in threads]
    time.sleep(1)
    final = {n: wait_status(one["id"], t, {"CONFIRMED", "FAILED"})["status"] for n, t in (("demo", demo), ("demo2", demo2))}
    winners = [n for n, v in final.items() if v == "CONFIRMED"]
    check("capacity 1, two simultaneous joins: exactly one CONFIRMED", len(winners) == 1, f"{answers} {final}")
    for n, t in (("demo", demo), ("demo2", demo2)):
        if final[n] == "CONFIRMED":
            call("DELETE", f"/api/group-events/{one['id']}/registrations", t)
    time.sleep(2)

    # --- permissions ----------------------------------------------------------
    body = {"trailId": sun["trailId"], "title": "should not exist", "capacity": 1,
            "registrationOpensAt": sun["registrationOpensAt"], "registrationClosesAt": sun["registrationClosesAt"],
            "startsAt": sun["startsAt"], "endsAt": sun["endsAt"]}
    s, _ = call("POST", "/api/group-events", demo, body)
    check("a normal user cannot create an event -> 403", s == 403, s)
    s, _ = call("POST", f"/api/group-events/{sun['id']}/cancel", demo)
    check("a normal user cannot cancel an event -> 403", s == 403, s)
    s, _ = call("GET", f"/api/group-events/{sun['id']}", admin)
    check("the organizer account can read events", s == 200, s)

    ok = all(results)
    print(f"\n{sum(results)}/{len(results)} checks passed")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
