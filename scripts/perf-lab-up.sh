#!/usr/bin/env bash
# Starts the Performance & Reliability Lab's monitoring on top of a RUNNING Local Demo.
#
#   scripts/perf-lab-up.sh            reuse the existing images
#   scripts/perf-lab-up.sh --build    also rebuild the activity-service image first
#   scripts/perf-lab-up.sh --instances 2   run TWO activity-service replicas (same image and config,
#                                     shared PostgreSQL and Redis, independent Caffeine caches):
#                                     127.0.0.1:8084 and 127.0.0.1:8085 (cache experiments C05, C07, C10)
#
# It adds Prometheus, Grafana, postgres-exporter and redis-exporter to the demo's Compose project
# and RESTARTS activity-service once (the lab publishes it on 127.0.0.1:8084, enables the
# test-only fault switch and a short stream min-idle). No other application container is touched,
# no volume is removed, nothing is asked. Stop it with scripts/perf-lab-down.sh.
#
# Honors COMPOSE_PROJECT_NAME (default: outdoor-demo). Configuration: deploy/local-demo/.env.demo
# and the generated, git-ignored deploy/perf-lab/.env.perf (created on the first run).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
PERF="$ROOT/deploy/perf-lab"
ENV_DEMO="$DEMO/.env.demo"
ENV_PERF="$PERF/.env.perf"
PROJECT="${COMPOSE_PROJECT_NAME:-outdoor-demo}"
export COMPOSE_PROJECT_NAME="$PROJECT"

BUILD=0
INSTANCES=1
while [ $# -gt 0 ]; do
  case "$1" in
    --build) BUILD=1 ;;
    --instances) shift; INSTANCES="${1:-}" ;;
    --instances=*) INSTANCES="${1#--instances=}" ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
case "$INSTANCES" in 1|2) ;; *) echo "--instances must be 1 or 2" >&2; exit 2 ;; esac

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop (or the Docker daemon) and try again." >&2
  exit 1
fi

demo_compose() { docker compose --env-file "$ENV_DEMO" -f "$DEMO/docker-compose.demo.yml" "$@"; }
lab_compose() {
  docker compose --env-file "$ENV_DEMO" --env-file "$ENV_PERF" \
    -f "$DEMO/docker-compose.demo.yml" -f "$PERF/docker-compose.perf.yml" "$@"
}

# --- The demo must already be running ------------------------------------------------------
if [ ! -f "$ENV_DEMO" ]; then
  echo "The Local Demo has not been started (deploy/local-demo/.env.demo is missing)." >&2
  echo "Start it first:  COMPOSE_PROJECT_NAME=$PROJECT scripts/demo-up.sh" >&2
  exit 1
fi
RUNNING="$(demo_compose ps --status running --services 2>/dev/null || true)"
MISSING=""
for svc in postgres redis keycloak activity-service edge; do
  echo "$RUNNING" | grep -qx "$svc" || MISSING="$MISSING $svc"
done
if [ -n "$MISSING" ]; then
  echo "The Local Demo (Compose project '$PROJECT') is not fully running; not running:$MISSING" >&2
  echo "Start it first:  COMPOSE_PROJECT_NAME=$PROJECT scripts/demo-up.sh" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_DEMO"
set +a
PG_USER="${POSTGRES_USER:-outdoor}"

# --- Docker memory preflight (warn only) -----------------------------------------------------
MEM_BYTES=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
MEM_GIB=$(( MEM_BYTES / 1073741824 ))
echo "Docker has ${MEM_GIB} GiB of memory and $(docker info --format '{{.NCPU}}' 2>/dev/null || echo '?') CPUs."
OTHER=$(docker ps --format '{{.Names}}' | grep -v "^${PROJECT}-" || true)
if [ -n "$OTHER" ]; then
  echo "Other containers share that memory:"
  # shellcheck disable=SC2086
  docker stats --no-stream --format '  {{.Name}}  {{.MemUsage}}  {{.CPUPerc}} CPU' $OTHER 2>/dev/null | head -8 || true
fi
if [ "$MEM_GIB" -gt 0 ] && [ "$MEM_GIB" -lt 6 ]; then
  echo "WARNING: less than 6 GiB for Docker. The lab adds about 0.8 GiB (k6 up to 1 GiB while a load test runs)." >&2
else
  echo "The lab adds about 0.8 GiB (Prometheus 384 MiB, Grafana 256 MiB, two exporters; k6 up to 1 GiB only while a load test runs)."
fi

# --- Generated local secrets (once; mode 600; never printed) ---------------------------------
rand_hex() { LC_ALL=C od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
if [ ! -f "$ENV_PERF" ]; then
  ( umask 077; : > "$ENV_PERF" )
  echo "Created deploy/perf-lab/.env.perf (local secrets, mode 600, git-ignored)."
fi
chmod 600 "$ENV_PERF"
for key in PERF_LAB_KEY PERF_GRAFANA_ADMIN_PASSWORD PERF_PG_RO_PASSWORD; do
  if ! grep -q "^${key}=" "$ENV_PERF"; then
    case "$key" in
      PERF_LAB_KEY) bytes=24 ;;
      *) bytes=16 ;;
    esac
    printf '%s=%s\n' "$key" "$(rand_hex "$bytes")" >> "$ENV_PERF"
  fi
done
PG_RO_PASSWORD="$(grep '^PERF_PG_RO_PASSWORD=' "$ENV_PERF" | cut -d= -f2-)"

# The k6 container mounts perf-lab/results (tokens in, summaries out); create it as the user.
mkdir -p "$ROOT/perf-lab/results" "$ROOT/perf-lab/k6"

# --- Read-only PostgreSQL role for the exporter (idempotent) ---------------------------------
# SELECT-only on activity_db plus pg_monitor (statistics views); sessions are read-only by default.
if ! demo_compose exec -T postgres psql -U "$PG_USER" -d postgres -Atc \
     "SELECT 1 FROM pg_database WHERE datname = 'activity_db'" | grep -q 1; then
  echo "activity_db does not exist in this demo database; run scripts/demo-up.sh once first." >&2
  exit 1
fi
demo_compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -d activity_db >/dev/null <<SQL
SET client_min_messages = warning;
\set pw '$PG_RO_PASSWORD'
SELECT format('CREATE ROLE perf_ro LOGIN PASSWORD %L', :'pw')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'perf_ro') \gexec
SELECT format('ALTER ROLE perf_ro WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'pw') \gexec
ALTER ROLE perf_ro SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE activity_db TO perf_ro;
GRANT pg_monitor TO perf_ro;
GRANT USAGE ON SCHEMA public TO perf_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO perf_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO perf_ro;
SQL
echo "PostgreSQL role perf_ro (SELECT-only on activity_db) is ready."

# --- activity-service: restart only if its configuration or image changed ---------------------
if [ "$BUILD" = 1 ]; then
  echo "--build: rebuilding the activity-service image (unchanged layers come from the cache)..."
  lab_compose build activity-service
fi
WANT_HASH="$(lab_compose config --hash activity-service 2>/dev/null | awk '{print $2}')"
CID="$(lab_compose ps -q activity-service 2>/dev/null | head -1)"
HAVE_HASH=""
[ -n "$CID" ] && HAVE_HASH="$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.config-hash" }}' "$CID" 2>/dev/null || true)"
HAVE_IMAGE=""
[ -n "$CID" ] && HAVE_IMAGE="$(docker inspect -f '{{.Image}}' "$CID" 2>/dev/null || true)"
WANT_IMAGE="$(docker image inspect -f '{{.Id}}' "outdoor/activity-service:${IMAGE_TAG:-local}" 2>/dev/null || true)"
if [ "$WANT_HASH" != "$HAVE_HASH" ] || { [ -n "$WANT_IMAGE" ] && [ "$WANT_IMAGE" != "$HAVE_IMAGE" ]; }; then
  echo "NOTE: activity-service will be RESTARTED now (published on 127.0.0.1:8084, perf-lab fault switch enabled,"
  echo "      stream min-idle 5s, or a newer image). Its database and Redis data are kept; this takes about a minute."
else
  echo "activity-service already runs with the lab configuration; not restarted."
fi
lab_compose up -d --no-deps --wait --wait-timeout 300 --scale "activity-service=${INSTANCES}" activity-service

# --- Monitoring services ----------------------------------------------------------------------
echo "Starting Prometheus, Grafana and the exporters..."
lab_compose --profile monitoring up -d --no-deps --wait --wait-timeout 180 \
  prometheus grafana postgres-exporter redis-exporter

cat <<INFO

Performance Lab monitoring is running (Compose project: ${PROJECT}).

  Grafana          http://localhost:3001    user: admin   (password stored in deploy/perf-lab/.env.perf)
  Prometheus       http://localhost:9091
  activity-service http://127.0.0.1:8084    (loopback only; /actuator/prometheus, fault switch needs the lab key)
                   ${INSTANCES} replica(s); a second one, if started (--instances 2), is on http://127.0.0.1:8085
  Application      http://localhost:${DEMO_WEB_PORT:-3000}

k6 is on demand (not started here):
  docker compose --env-file deploy/local-demo/.env.demo --env-file deploy/perf-lab/.env.perf \\
    -f deploy/local-demo/docker-compose.demo.yml -f deploy/perf-lab/docker-compose.perf.yml \\
    --profile k6 run --rm k6 run -o experimental-prometheus-rw --tag testid=<runId> /scripts/<script>.js

Stop the lab with scripts/perf-lab-down.sh (restores activity-service to the plain demo configuration).
INFO
