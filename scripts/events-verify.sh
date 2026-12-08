#!/usr/bin/env bash
# Verifies the event-driven lab: Kafka, topics, Kafka Connect, connectors, PostgreSQL logical replication,
# and an end-to-end change-data-capture smoke test. Prints PASS / FAIL / SKIP lines; exits non-zero on any FAIL.
#
#   scripts/events-verify.sh                       run all checks
#   scripts/events-verify.sh --no-smoke            structural checks only (no write to activity_db)
#   scripts/events-verify.sh --save-samples DIR    also write the captured CDC records of the smoke test to DIR
#                                                  (cdc-group-events-{create,update-revision,update-seats,delete,
#                                                  tombstone}.json; snapshot if one is still in the topic)
#
# The smoke test inserts ONE synthetic group_events row (title "ED-Smoke ..."), updates a cacheable column
# (the trigger bumps revision), updates seats_taken (revision must NOT change), deletes the row, and shows
# the records the topic otc.public.group_events received for it within 30 s. It always deletes its row.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
PERF="$ROOT/deploy/perf-lab"
EVENTS="$ROOT/deploy/event-driven"
ENV_DEMO="$DEMO/.env.demo"
PROJECT="${COMPOSE_PROJECT_NAME:-outdoor-demo}"
export COMPOSE_PROJECT_NAME="$PROJECT"
CONNECT_URL="${CONNECT_URL:-http://127.0.0.1:8183}"
SMOKE=1
SAMPLES_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --no-smoke) SMOKE=0 ;;
    --save-samples) shift; SAMPLES_DIR="${1:?--save-samples needs a directory}" ;;
    -h|--help) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

FAILS=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; FAILS=$((FAILS + 1)); }
skip() { printf 'SKIP  %s\n' "$*"; }
check() { # check "description" command...
  local d="$1"; shift
  if "$@" >/dev/null 2>&1; then pass "$d"; else fail "$d"; fi
}

[ -f "$ENV_DEMO" ] || { echo "deploy/local-demo/.env.demo is missing; start the demo first." >&2; exit 2; }
PG_USER="$(grep '^POSTGRES_USER=' "$ENV_DEMO" | cut -d= -f2- | tr -d "\"'")"; PG_USER="${PG_USER:-outdoor}"
# Only the container names are needed; no secret is read here.
cid() { docker ps --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=$1" --format '{{.ID}}' | head -1; }
KAFKA="$(cid kafka)"; PG="$(cid postgres)"
[ -n "$KAFKA" ] || { fail "kafka container is not running (scripts/events-up.sh)"; exit 1; }
[ -n "$PG" ] || { fail "postgres container is not running"; exit 1; }
kx() { docker exec "$KAFKA" "$@"; }
sql() { docker exec "$PG" psql -U "$PG_USER" -d "${DB:-activity_db}" -v ON_ERROR_STOP=1 -Atq -c "$1"; }
BIN=/opt/kafka/bin

echo "== Kafka and topics"
check "Kafka broker answers on kafka:9092" kx env KAFKA_HEAP_OPTS=-Xmx96m $BIN/kafka-broker-api-versions.sh --bootstrap-server localhost:9092
TOPICS_LIST="$(kx env KAFKA_HEAP_OPTS=-Xmx96m $BIN/kafka-topics.sh --bootstrap-server localhost:9092 --list 2>/dev/null)"
for t in otc.public.group_events otc.public.group_events.DLT events.Registration events.Registration.DLT events.LabDirect events.LabOutbox connect-configs connect-offsets connect-status; do
  if echo "$TOPICS_LIST" | grep -qx "$t"; then pass "topic $t exists"; else fail "topic $t is missing"; fi
done

echo "== Kafka Connect"
check "Connect REST API answers ($CONNECT_URL)" curl -fsS -m 5 "$CONNECT_URL/"
OUTBOX_TABLE="$(sql "SELECT to_regclass('public.registration_domain_outbox') IS NOT NULL" 2>/dev/null || echo f)"
connector_check() {
  local name="$1" state
  state="$(curl -fsS -m 5 "$CONNECT_URL/connectors/$name/status" 2>/dev/null | python3 -I -c '
import json, sys
try:
    s = json.load(sys.stdin)
    t = [x["state"] for x in s["tasks"]]
    print(s["connector"]["state"] + " " + ("RUNNING" if t and all(x == "RUNNING" for x in t) else ",".join(t) or "NO_TASKS"))
except Exception:
    print("MISSING MISSING")
')"
  if [ "$state" = "RUNNING RUNNING" ]; then pass "connector $name and its task are RUNNING"; else fail "connector $name: connector/task state is '$state'"; fi
}
connector_check otc-cache-cdc
if [ "$OUTBOX_TABLE" = "t" ]; then connector_check otc-domain-outbox
else skip "connector otc-domain-outbox (registration_domain_outbox does not exist yet: Flyway V5 not applied)"; fi

echo "== PostgreSQL logical replication"
[ "$(sql 'SHOW wal_level')" = "logical" ] && pass "wal_level = logical" || fail "wal_level is not logical"
slot_check() {
  local slot="$1" active
  active="$(DB=postgres sql "SELECT active FROM pg_replication_slots WHERE slot_name = '$slot'")"
  case "$active" in t) pass "replication slot $slot exists and is active" ;;
    f) fail "replication slot $slot exists but is NOT active (connector stopped: WAL is being retained)" ;;
    *) fail "replication slot $slot does not exist" ;; esac
}
slot_check dbz_cache_slot
if [ "$OUTBOX_TABLE" = "t" ]; then slot_check dbz_outbox_slot; else skip "slot dbz_outbox_slot (no outbox table yet)"; fi
pub_tables() { sql "SELECT coalesce(string_agg(schemaname || '.' || tablename, ',' ORDER BY tablename), '') FROM pg_publication_tables WHERE pubname = '$1'"; }
[ "$(pub_tables dbz_cache_pub)" = "public.group_events" ] && pass "publication dbz_cache_pub contains exactly public.group_events" \
  || fail "publication dbz_cache_pub contains '$(pub_tables dbz_cache_pub)'"
if [ "$OUTBOX_TABLE" = "t" ]; then
  [ "$(pub_tables dbz_outbox_pub)" = "public.registration_domain_outbox" ] && pass "publication dbz_outbox_pub contains exactly public.registration_domain_outbox" \
    || fail "publication dbz_outbox_pub contains '$(pub_tables dbz_outbox_pub)'"
else skip "publication dbz_outbox_pub (no outbox table yet)"; fi
[ "$(sql "SELECT relreplident FROM pg_class WHERE oid = 'public.group_events'::regclass")" = "f" ] \
  && pass "group_events REPLICA IDENTITY is FULL" || fail "group_events REPLICA IDENTITY is not FULL"
LAG="$(DB=postgres sql "SELECT coalesce(pg_wal_lsn_diff(pg_current_wal_lsn(), confirmed_flush_lsn), -1)::bigint FROM pg_replication_slots WHERE slot_name='dbz_cache_slot'")"
echo "INFO  dbz_cache_slot unconfirmed WAL: ${LAG:-?} bytes (stays small while the heartbeat runs)"

# ---------------------------------------------------------------------------------------------------
SMOKE_ID=""
# Idempotent: removes the ED-Smoke row and its published invalidation intents, then forgets the id.
smoke_cleanup() {
  local id="$SMOKE_ID"
  [ -n "$id" ] || return 0
  SMOKE_ID=""
  sql "DELETE FROM group_events WHERE id = '$id'" >/dev/null 2>&1 || true
  sql "DELETE FROM cache_invalidation_outbox WHERE resource_id = '$id' AND published_at IS NOT NULL" >/dev/null 2>&1 || true
}

smoke() {
  echo "== End-to-end CDC smoke (group_events -> Debezium -> otc.public.group_events)"
  local ID TRAIL start end diff deadline
  ID="$(uuidgen | tr 'A-Z' 'a-z')"; TRAIL="$(uuidgen | tr 'A-Z' 'a-z')"
  # Always remove the synthetic row (and its already published invalidation intents), even on failure
  # and on an interrupted run (Ctrl-C / kill): the cleanup is idempotent and runs on RETURN, EXIT, INT and TERM.
  SMOKE_ID="$ID"
  trap smoke_cleanup RETURN
  trap smoke_cleanup EXIT
  trap 'smoke_cleanup; exit 130' INT
  trap 'smoke_cleanup; exit 143' TERM

  sql "INSERT INTO group_events (id, organizer_subject, trail_id, title, capacity, starts_at, ends_at, registration_opens_at, registration_closes_at)
       VALUES ('$ID', 'ed-smoke-subject', '$TRAIL', 'ED-Smoke ${ID:0:8}', 5, now() + interval '2 days', now() + interval '2 days 3 hours',
               now() - interval '1 hour', now() + interval '1 day')" || { fail "smoke: insert failed"; return; }
  sql "UPDATE group_events SET title = 'ED-Smoke ${ID:0:8} renamed' WHERE id = '$ID'" >/dev/null           # cacheable column: revision 1 -> 2
  sql "UPDATE group_events SET seats_taken = 1 WHERE id = '$ID'" >/dev/null                                 # seats only: revision stays 2
  sql "DELETE FROM group_events WHERE id = '$ID'" >/dev/null                                                # delete, then a tombstone
  echo "INFO  smoke row $ID: insert, rename (revision bump), seats_taken change, delete executed"

  # Read the topic from the beginning (it is small: 24 h retention) and keep the records of this row id.
  # Repeat for up to 30 s until the 5 expected records (c, u, u, d, tombstone) are there. Every pass is one
  # consumer JVM, which is slow on a loaded laptop, so the passes are few.
  local RAW="" deadline=$(( $(date +%s) + 30 ))
  while :; do
    RAW="$(kx env KAFKA_HEAP_OPTS=-Xmx96m $BIN/kafka-console-consumer.sh --bootstrap-server localhost:9092 --topic otc.public.group_events \
        --from-beginning --timeout-ms 4000 \
        --formatter-property print.key=true --formatter-property print.timestamp=true --formatter-property print.partition=true \
        --formatter-property print.offset=true --formatter-property key.separator='|||' 2>/dev/null)"
    [ "$(printf '%s\n' "$RAW" | grep -c "$ID")" -ge 5 ] && break
    [ "$(date +%s)" -ge "$deadline" ] && break
    sleep 1
  done

  local RESULT
  RESULT="$(printf '%s' "$RAW" | python3 -I -c '
import json, sys
rid = sys.argv[1]
rows = []
for line in sys.stdin:
    line = line.rstrip("\n")
    if rid not in line:
        if (chr(34) + "op" + chr(34) + ":" + chr(34) + "r" + chr(34)) in line and not any(r.get("snapshot") for r in rows):
            sp = line.split("|||")
            if len(sp) >= 5:
                rows.append({"snapshot": True, "attrs": {}, "key": sp[3], "value": "|||".join(sp[4:])})
        continue
    # print.timestamp / partition / offset / key / value are all separated by the key separator "|||"
    parts = line.split("|||")
    if len(parts) < 5:
        continue
    key, value = parts[3], "|||".join(parts[4:])
    attrs = {}
    for p in parts[:3]:
        k, _, v = p.partition(":")
        attrs[k.strip()] = v.strip()
    rows.append({"attrs": attrs, "key": key, "value": value})
print(json.dumps(rows))
' "$ID")"
  [ -n "$RESULT" ] || RESULT="[]"

  python3 -I - "$ID" "$RESULT" "$SAMPLES_DIR" <<'PY'
import json, os, sys
rid, rows, outdir = sys.argv[1], json.loads(sys.argv[2]), sys.argv[3]
ops, samples = [], {}
snap = None
for r in rows:
    k = json.loads(r["key"]) if r["key"].startswith("{") else r["key"]
    raw = r["value"]
    ts = r["attrs"].get("CreateTime", "")
    if r.get("snapshot"):          # a snapshot (op "r") record of another event, kept only as a sample
        snap = {"key": k, "value": json.loads(raw)}
        continue
    if raw in ("null", "", "NULL"):
        ops.append(("tombstone", None, None, None, ts))
        samples["tombstone"] = {"key": k, "value": None, "partition": r["attrs"].get("Partition"), "offset": r["attrs"].get("Offset"), "timestamp": ts}
        continue
    v = json.loads(raw)
    op, before, after, src = v.get("op"), v.get("before"), v.get("after"), v.get("source", {})
    kind = {"c": "create", "r": "snapshot", "d": "delete"}.get(op)
    if op == "u":
        kind = "update-revision" if (after or {}).get("revision") != (before or {}).get("revision") else "update-seats"
    ops.append((op, (before or {}).get("revision"), (after or {}).get("revision"), src.get("ts_ms"), v.get("ts_ms")))
    samples[kind] = {"key": k, "value": v, "partition": r["attrs"].get("Partition"), "offset": r["attrs"].get("Offset"), "timestamp": ts}
print("INFO  records observed for the smoke row (op, revision before -> after, Debezium source.ts_ms, connector ts_ms, latency ms):")
for op, b, a, s, t in ops:
    lat = (t - s) if isinstance(s, int) and isinstance(t, int) else "-"
    print("INFO    %-9s revision %s -> %s   source.ts_ms=%s   ts_ms=%s   latency=%s ms" % (op, b, a, s, t if t else "-", lat))
seq = [o[0] for o in ops]
expected = ["c", "u", "u", "d", "tombstone"]
rev_ok = len(ops) == 5 and ops[1][1] != ops[1][2] and ops[2][1] == ops[2][2]
print("RESULT " + ("OK" if seq == expected and rev_ok else "BAD") + " " + ",".join(seq))
if outdir and seq == expected:
    os.makedirs(outdir, exist_ok=True)
    for kind, s in samples.items():
        with open(os.path.join(outdir, "cdc-group-events-%s.json" % kind), "w") as f:
            json.dump(s, f, indent=2); f.write("\n")
    if snap:
        with open(os.path.join(outdir, "cdc-group-events-snapshot.json"), "w") as f:
            json.dump(snap, f, indent=2); f.write("\n")
        print("INFO  saved a snapshot (op r) record")
    else:
        print("INFO  no snapshot record left in the topic (24 h retention); cdc-group-events-snapshot.json not written")
PY
}

if [ "$SMOKE" = 1 ]; then
  # Run the smoke and keep its output to inspect the RESULT line.
  SMOKE_OUT="$(smoke 2>&1)"; echo "$SMOKE_OUT" | grep -v '^RESULT'
  if echo "$SMOKE_OUT" | grep -q '^FAIL'; then FAILS=$((FAILS + 1))
  elif echo "$SMOKE_OUT" | grep -q '^RESULT OK'; then
    pass "CDC smoke: c, u (revision bumped), u (seats only, revision unchanged), d, tombstone arrived within 30 s"
  else
    fail "CDC smoke: unexpected sequence ($(echo "$SMOKE_OUT" | grep '^RESULT' | cut -d' ' -f2-))"
  fi
else
  skip "CDC smoke (--no-smoke)"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "events-verify: ALL CHECKS PASSED"; exit 0; fi
echo "events-verify: $FAILS CHECK(S) FAILED"; exit 1
