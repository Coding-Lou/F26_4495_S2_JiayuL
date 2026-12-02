#!/usr/bin/env bash
# Starts the event-driven lab (Kafka, Kafka Connect with Debezium, optional notification-service) on top of
# a RUNNING Local Demo and Performance Lab.
#
#   scripts/events-up.sh                    start or update everything
#   scripts/events-up.sh --no-notification  do not start notification-service
#
# What it does, in order (every step is idempotent, safe to run again at any time):
#   1. generates deploy/event-driven/.env.events (random Debezium password, mode 600, git-ignored);
#   2. fetches the pinned Prometheus JMX exporter agent into deploy/event-driven/jmx/ (checksum verified);
#   3. recreates the demo postgres ONCE with logical-replication settings (its data volume is kept);
#   4. starts Kafka, creates the topics, starts Kafka Connect and the Kafka exporter;
#   5. applies deploy/event-driven/postgres/init-cdc.sql (role, publications, notification_db);
#   6. registers the Debezium connectors (the outbox connector only when its table exists);
#   7. applies the overlay settings to the activity-service replicas (restarts them only if they changed);
#   8. starts notification-service if its image exists locally;
#   9. loads the Prometheus scrape jobs and the extra postgres-exporter queries.
# Nothing is deleted: no volume, no database, no replication slot. Stop with scripts/events-down.sh.
#
# Honors COMPOSE_PROJECT_NAME (default: outdoor-demo) and ACTIVITY_READ_CACHE_INVALIDATION_MODE
# (OUTBOX_RELAY default, CDC or BOTH).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
PERF="$ROOT/deploy/perf-lab"
EVENTS="$ROOT/deploy/event-driven"
ENV_DEMO="$DEMO/.env.demo"
ENV_PERF="$PERF/.env.perf"
ENV_EVENTS="$EVENTS/.env.events"
PROJECT="${COMPOSE_PROJECT_NAME:-outdoor-demo}"
export COMPOSE_PROJECT_NAME="$PROJECT"
JMX_VERSION=1.0.1
JMX_JAR="$EVENTS/jmx/jmx_prometheus_javaagent-${JMX_VERSION}.jar"
JMX_SHA256=7d61f737fd661610ccc14aea79764faa1ea94a340cbc8f0029b3d2edea3d80c1

NOTIFICATION=1
while [ $# -gt 0 ]; do
  case "$1" in
    --no-notification) NOTIFICATION=0 ;;
    -h|--help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop (or the Docker daemon) and try again." >&2
  exit 1
fi
for f in "$ENV_DEMO" "$ENV_PERF"; do
  if [ ! -f "$f" ]; then
    echo "$(basename "$f") is missing. Start the demo (scripts/demo-up.sh) and the lab (scripts/perf-lab-up.sh) first." >&2
    exit 1
  fi
done

# --- Generated local secrets (once; mode 600; never printed) -------------------------------------
rand_hex() { LC_ALL=C od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
if [ ! -f "$ENV_EVENTS" ]; then
  ( umask 077; : > "$ENV_EVENTS" )
  echo "Created deploy/event-driven/.env.events (local secrets, mode 600, git-ignored)."
fi
chmod 600 "$ENV_EVENTS"
if ! grep -q '^DEBEZIUM_DB_PASSWORD=' "$ENV_EVENTS"; then
  printf 'DEBEZIUM_DB_PASSWORD=%s\n' "$(rand_hex 16)" >> "$ENV_EVENTS"
fi
DBZ_PASSWORD="$(grep '^DEBEZIUM_DB_PASSWORD=' "$ENV_EVENTS" | cut -d= -f2-)"

set -a
# shellcheck disable=SC1090
. "$ENV_DEMO"
set +a
PG_USER="${POSTGRES_USER:-outdoor}"

# --- JMX exporter agent (pinned, checksum verified; the jar is git-ignored) -----------------------
mkdir -p "$EVENTS/jmx"
sha256_of() { shasum -a 256 "$1" 2>/dev/null | awk '{print $1}' || sha256sum "$1" | awk '{print $1}'; }
if [ ! -f "$JMX_JAR" ] || [ "$(sha256_of "$JMX_JAR")" != "$JMX_SHA256" ]; then
  echo "Downloading the Prometheus JMX exporter agent $JMX_VERSION from Maven Central..."
  curl -fsSL -m 120 -o "$JMX_JAR.part" \
    "https://repo1.maven.org/maven2/io/prometheus/jmx/jmx_prometheus_javaagent/${JMX_VERSION}/jmx_prometheus_javaagent-${JMX_VERSION}.jar"
  if [ "$(sha256_of "$JMX_JAR.part")" != "$JMX_SHA256" ]; then
    rm -f "$JMX_JAR.part"
    echo "Checksum mismatch for the JMX exporter agent; refusing to use it." >&2
    exit 1
  fi
  mv "$JMX_JAR.part" "$JMX_JAR"
fi

ev_compose() {
  docker compose --env-file "$ENV_DEMO" --env-file "$ENV_PERF" --env-file "$ENV_EVENTS" \
    -f "$DEMO/docker-compose.demo.yml" -f "$PERF/docker-compose.perf.yml" \
    -f "$EVENTS/docker-compose.events.yml" --profile monitoring "$@"
}
pg_sql() { ev_compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }

# Applies init-cdc.sql. The password is passed on stdin (never on a command line) and redacted from any output.
apply_init_cdc() {
  local out rc=0
  out="$({ printf '\\set dbz_pw '"'"'%s'"'"'\n' "$DBZ_PASSWORD"; cat "$EVENTS/postgres/init-cdc.sql"; } | pg_sql -d activity_db 2>&1)" || rc=$?
  out="${out//$DBZ_PASSWORD/<redacted>}"
  if [ "$rc" -ne 0 ]; then
    echo "init-cdc.sql FAILED:" >&2; echo "$out" | grep -E 'ERROR|FATAL|DETAIL|HINT' >&2 || true; return 1
  fi
  [ "${1:-}" = quiet ] || echo "$out" | grep -E 'NOTICE|SKIPPED' | sed 's/^psql:[^ ]* //' || true
}

# Waits until every named service reports healthy (or running, when it has no healthcheck).
wait_healthy() {
  local timeout="$1"; shift
  local deadline=$(( $(date +%s) + timeout )) svc cid state
  for svc in "$@"; do
    while :; do
      cid="$(ev_compose ps -q "$svc" 2>/dev/null | head -1)"
      state=""
      [ -n "$cid" ] && state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || true)"
      { [ "$state" = "healthy" ] || [ "$state" = "running" ]; } && break
      if [ "$(date +%s)" -ge "$deadline" ]; then
        echo "Timed out waiting for $svc (state: ${state:-none}). Logs: docker logs ${cid:-$svc} --tail 40" >&2
        return 1
      fi
      sleep 2
    done
  done
}

RUNNING="$(ev_compose ps --status running --services 2>/dev/null || true)"
for svc in postgres redis activity-service; do
  echo "$RUNNING" | grep -qx "$svc" || { echo "Service $svc of the Local Demo is not running; start the demo (and the lab) first." >&2; exit 1; }
done

# --- Docker memory preflight (warn only) -----------------------------------------------------------
MEM_GIB=$(( $(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0) / 1073741824 ))
echo "Docker has ${MEM_GIB} GiB of memory. The event-driven lab adds about 1.2 GiB (Kafka <= 768 MiB, Connect <= 1 GiB limit, exporter, notification-service)."

# --- 3. PostgreSQL: logical replication settings --------------------------------------------------
CUR_WAL="$(pg_sql -d postgres -Atc 'SHOW wal_level' 2>/dev/null || echo unknown)"
if [ "$CUR_WAL" != "logical" ]; then
  echo "NOTE: recreating the demo postgres container ONCE to enable logical replication (wal_level=$CUR_WAL -> logical)."
  echo "      The data volume is kept; applications reconnect on their own. This takes about a minute."
fi
ev_compose up -d --no-deps --wait --wait-timeout 240 postgres
[ "$(pg_sql -d postgres -Atc 'SHOW wal_level')" = "logical" ] || { echo "postgres did not start with wal_level=logical" >&2; exit 1; }

# --- 4. Kafka, topics, Kafka Connect, Kafka exporter ----------------------------------------------
echo "Starting Kafka, creating topics, starting Kafka Connect and the Kafka exporter..."
ev_compose up -d kafka kafka-init kafka-connect kafka-exporter
wait_healthy 240 kafka kafka-connect kafka-exporter

# --- 5. Debezium role, publications, notification_db ----------------------------------------------
echo "Applying deploy/event-driven/postgres/init-cdc.sql..."
apply_init_cdc || exit 1
OUTBOX_TABLE="$(pg_sql -d activity_db -Atc "SELECT to_regclass('public.registration_domain_outbox') IS NOT NULL")"
if [ "$OUTBOX_TABLE" = "t" ]; then
  EVENTS_REGISTER_OUTBOX=true
else
  EVENTS_REGISTER_OUTBOX=false
  echo "NOTE: registration_domain_outbox does not exist yet. It is created by Flyway V5 when an activity-service"
  echo "      image that contains V5 starts. Run scripts/events-up.sh again afterwards."
fi
export EVENTS_REGISTER_OUTBOX

# --- 6. Connectors --------------------------------------------------------------------------------
echo "Registering connectors..."
ev_compose run --rm -T connector-init

# --- 7. activity-service replicas get the overlay settings (restarted only if their config changed) -
REPLICAS="$(echo "$(ev_compose ps -q activity-service 2>/dev/null | wc -l)" | tr -d ' ')"
[ "${REPLICAS:-0}" -ge 1 ] 2>/dev/null || REPLICAS=1
echo "Applying the event-driven settings to $REPLICAS activity-service replica(s) (restarted only if they changed)..."
ev_compose up -d --no-deps --wait --wait-timeout 300 --scale "activity-service=${REPLICAS}" activity-service
# V5 may have just been applied by that start.
OUTBOX_TABLE="$(pg_sql -d activity_db -Atc "SELECT to_regclass('public.registration_domain_outbox') IS NOT NULL")"
if [ "$OUTBOX_TABLE" = "t" ] && [ "$EVENTS_REGISTER_OUTBOX" = "false" ]; then
  echo "registration_domain_outbox now exists: applying init-cdc.sql again and registering the outbox connector..."
  apply_init_cdc quiet || exit 1
  EVENTS_REGISTER_OUTBOX=true; export EVENTS_REGISTER_OUTBOX
  ev_compose run --rm -T connector-init
fi

# --- 8. notification-service (image built elsewhere) ----------------------------------------------
NOTIF_STATE="not started"
if [ "$NOTIFICATION" = 1 ]; then
  if docker image inspect "outdoor/notification-service:${IMAGE_TAG:-local}" >/dev/null 2>&1; then
    echo "Starting notification-service..."
    ev_compose up -d --no-deps --wait --wait-timeout 180 notification-service && NOTIF_STATE="running" || NOTIF_STATE="FAILED to become healthy"
    "$EVENTS/postgres/grant-lab-ro.sh" || true
  else
    NOTIF_STATE="skipped (image outdoor/notification-service:${IMAGE_TAG:-local} not built yet)"
    echo "notification-service: $NOTIF_STATE"
    "$EVENTS/postgres/grant-lab-ro.sh" || true
  fi
fi

# --- 9. Prometheus scrape jobs and postgres-exporter queries --------------------------------------
PROM_CID="$(ev_compose ps -q prometheus 2>/dev/null | head -1)"
if [ -n "$PROM_CID" ]; then
  if ! curl -fsS -m 5 http://127.0.0.1:9091/api/v1/status/config 2>/dev/null | grep -q 'job_name: kafka-exporter'; then
    echo "Reloading Prometheus (new scrape jobs)..."
    docker kill -s HUP "$PROM_CID" >/dev/null
    sleep 3
    if ! curl -fsS -m 5 http://127.0.0.1:9091/api/v1/status/config 2>/dev/null | grep -q 'job_name: kafka-exporter'; then
      echo "Prometheus did not pick up the new config on SIGHUP; restarting it (its volume is kept)."
      ev_compose restart prometheus >/dev/null
    fi
  fi
fi
PGX_CID="$(ev_compose ps -q postgres-exporter 2>/dev/null | head -1)"
if [ -n "$PGX_CID" ]; then
  Q_MTIME="$(stat -f %m "$PERF/postgres-exporter/queries.yaml" 2>/dev/null || stat -c %Y "$PERF/postgres-exporter/queries.yaml")"
  C_START="$(date -u -j -f '%Y-%m-%dT%H:%M:%S' "$(docker inspect -f '{{.State.StartedAt}}' "$PGX_CID" | cut -c1-19)" +%s 2>/dev/null \
            || date -u -d "$(docker inspect -f '{{.State.StartedAt}}' "$PGX_CID")" +%s)"
  if [ "$Q_MTIME" -gt "$C_START" ]; then
    echo "Restarting postgres-exporter (queries.yaml changed)..."
    ev_compose restart postgres-exporter >/dev/null
  fi
fi

# --- Status ---------------------------------------------------------------------------------------
echo
echo "Event-driven lab status (Compose project: ${PROJECT})"
printf '  %-22s %s\n' "SERVICE" "STATE"
for svc in postgres kafka kafka-connect kafka-exporter notification-service activity-service; do
  for cid in $(ev_compose ps -q "$svc" 2>/dev/null); do
    printf '  %-22s %s\n' "$svc" "$(docker inspect -f '{{.State.Status}} {{if .State.Health}}({{.State.Health.Status}}){{end}}' "$cid")"
  done
done
[ "$NOTIFICATION" = 1 ] && [ "$NOTIF_STATE" != "running" ] && printf '  %-22s %s\n' "notification-service" "$NOTIF_STATE"
echo "  connectors:"
curl -fsS -m 10 "http://127.0.0.1:8183/connectors?expand=status" 2>/dev/null | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    print("    (Connect REST not reachable)"); sys.exit(0)
if not d: print("    (none registered)")
for n, v in sorted(d.items()):
    s = v["status"]
    print("    %-20s connector=%s tasks=%s" % (n, s["connector"]["state"], ",".join(t["state"] for t in s["tasks"]) or "-"))
'
echo "  replication slots:"
pg_sql -d postgres -Atc "SELECT '    ' || slot_name || '  active=' || active || '  wal_status=' || coalesce(wal_status,'-') FROM pg_replication_slots ORDER BY slot_name" || true
cat <<INFO

  Kafka (host)       127.0.0.1:29092      (containers: kafka:9092)
  Kafka Connect REST http://127.0.0.1:8183 (loopback only)
  notification-svc   http://127.0.0.1:8087
  Invalidation mode  ${ACTIVITY_READ_CACHE_INVALIDATION_MODE:-OUTBOX_RELAY}   (switch: ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC scripts/events-up.sh)

Verify with scripts/events-verify.sh. Stop with scripts/events-down.sh (keeps all data, volumes and slots).
INFO
