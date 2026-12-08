#!/usr/bin/env bash
# Registers or updates the Debezium connectors through the Kafka Connect REST API. Idempotent:
# PUT /connectors/<name>/config creates the connector or updates its configuration in place (a connector
# whose configuration did not change is not restarted or re-snapshotted).
#
# Runs inside the Debezium image (compose service connector-init). Environment:
#   CONNECT_URL, DEBEZIUM_DB_HOST, DEBEZIUM_DB_PASSWORD   from compose; the password never touches a file
#   REGISTER_OUTBOX_CONNECTOR   "true" only when registration_domain_outbox exists
set -euo pipefail

: "${CONNECT_URL:?}" "${DEBEZIUM_DB_HOST:?}" "${DEBEZIUM_DB_PASSWORD:?}"

# Substitute only the two placeholders, leaving others such as ${routedByValue} (Event Router) intact.
render() {
  python3 -I - "$1" <<'PY'
import os, sys
text = open(sys.argv[1], encoding="utf-8").read()
for key in ("DEBEZIUM_DB_HOST", "DEBEZIUM_DB_PASSWORD"):
    text = text.replace("${" + key + "}", os.environ[key])
sys.stdout.write(text)
PY
}

register() {
  local name="$1" file="$2" code
  code="$(render "$file" | curl -sS -o /tmp/response.json -w '%{http_code}' -X PUT \
      -H 'Content-Type: application/json' --data-binary @- "$CONNECT_URL/connectors/$name/config")"
  case "$code" in
    200|201) echo "connector $name: registered/updated (HTTP $code)" ;;
    *) echo "connector $name: FAILED (HTTP $code)" >&2
       # The response never contains the password (Connect masks it); still print only the message.
       python3 -I -c "import json;d=json.load(open('/tmp/response.json'));print(d.get('message',d))" >&2 || true
       return 1 ;;
  esac
}

register otc-cache-cdc /connectors/otc-cache-cdc.json
if [ "${REGISTER_OUTBOX_CONNECTOR:-false}" = "true" ]; then
  register otc-domain-outbox /connectors/otc-domain-outbox.json
else
  echo "connector otc-domain-outbox: skipped (registration_domain_outbox does not exist yet; run scripts/events-up.sh again after the activity-service image with Flyway V5 has started)"
fi
