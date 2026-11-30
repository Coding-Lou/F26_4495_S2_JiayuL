"""Lets the Vite development server (http://localhost:5173) sign in to the Local Demo's Keycloak.

The demo realm is imported once, with only the demo origin (:3000) as a valid
redirect. scripts/demo-up.sh --dev runs this to add the development origin to the
public client `outdoor-web`, through Keycloak's admin API. Idempotent: it only adds
what is missing, touches only that client, and changes nothing else in the realm.
Demo realm only; Keycloak admin credentials come from the environment.
Python standard library only.
"""

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get("KEYCLOAK_INTERNAL_URL", "http://keycloak:8080").rstrip("/")
REALM = "outdoor-trip"
ORIGIN = os.environ.get("DEV_ORIGIN", "http://localhost:5173")
WANT_REDIRECTS = [ORIGIN + "/auth/callback", ORIGIN + "/silent-check-sso.html"]


def call(method, url, token=None, body=None, form=None):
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
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def main():
    try:
        token = call("POST", f"{BASE}/realms/master/protocol/openid-connect/token", form={
            "grant_type": "password", "client_id": "admin-cli",
            "username": os.environ["KEYCLOAK_ADMIN"], "password": os.environ["KEYCLOAK_ADMIN_PASSWORD"],
        })["access_token"]
        clients = call("GET", f"{BASE}/admin/realms/{REALM}/clients?clientId=outdoor-web", token)
    except (urllib.error.URLError, KeyError) as error:
        sys.exit(f"dev-setup: could not reach the Keycloak admin API: {error}")
    if not clients:
        sys.exit("dev-setup: client outdoor-web not found in the demo realm")
    client = clients[0]

    changed = False
    redirects = list(client.get("redirectUris", []))
    for uri in WANT_REDIRECTS:
        if uri not in redirects:
            redirects.append(uri)
            changed = True
    origins = list(client.get("webOrigins", []))
    if ORIGIN not in origins:
        origins.append(ORIGIN)
        changed = True
    attributes = dict(client.get("attributes", {}))
    logout = [u for u in attributes.get("post.logout.redirect.uris", "").split("##") if u]
    if ORIGIN + "/" not in logout:
        logout.append(ORIGIN + "/")
        attributes["post.logout.redirect.uris"] = "##".join(logout)
        changed = True

    if not changed:
        print(f"dev-setup: {ORIGIN} is already allowed for outdoor-web")
        return
    client.update({"redirectUris": redirects, "webOrigins": origins, "attributes": attributes})
    call("PUT", f"{BASE}/admin/realms/{REALM}/clients/{client['id']}", token, client)
    print(f"dev-setup: allowed {ORIGIN} for outdoor-web (redirects, web origin, post-logout)")


if __name__ == "__main__":
    main()
