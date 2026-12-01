#!/usr/bin/env bash
# Stops the Performance & Reliability Lab's monitoring and puts activity-service back to the plain
# Local Demo configuration (this restarts activity-service once: the loopback port and the
# fault switch go away). Application volumes are never removed; the monitoring data volumes
# (perf-prometheus-data, perf-grafana-data) are kept too, so dashboards and history survive.
#
#   scripts/perf-lab-down.sh
#
# Honors COMPOSE_PROJECT_NAME (default: outdoor-demo).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
PERF="$ROOT/deploy/perf-lab"
ENV_DEMO="$DEMO/.env.demo"
ENV_PERF="$PERF/.env.perf"
PROJECT="${COMPOSE_PROJECT_NAME:-outdoor-demo}"
export COMPOSE_PROJECT_NAME="$PROJECT"

case "${1:-}" in
  "") ;;
  -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
esac

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running; nothing to stop." >&2
  exit 1
fi
if [ ! -f "$ENV_DEMO" ]; then
  echo "deploy/local-demo/.env.demo is missing: the Local Demo was never started here. Nothing to do."
  exit 0
fi

# The overlay needs its secrets only to be parsed; without .env.perf use placeholders for "stop".
if [ -f "$ENV_PERF" ]; then
  PERF_ENV=(--env-file "$ENV_PERF")
else
  PERF_ENV=()
  export PERF_LAB_KEY=unused PERF_GRAFANA_ADMIN_PASSWORD=unused PERF_PG_RO_PASSWORD=unused
fi
lab_compose() {
  docker compose --env-file "$ENV_DEMO" ${PERF_ENV[@]+"${PERF_ENV[@]}"} \
    -f "$DEMO/docker-compose.demo.yml" -f "$PERF/docker-compose.perf.yml" \
    --profile monitoring --profile k6 "$@"
}

echo "Stopping the lab services (Prometheus, Grafana, exporters, k6)..."
lab_compose stop prometheus grafana postgres-exporter redis-exporter k6 2>/dev/null || true
lab_compose rm -f prometheus grafana postgres-exporter redis-exporter k6 2>/dev/null || true

echo "Restoring activity-service to the plain demo configuration (restarts it once)..."
docker compose --env-file "$ENV_DEMO" -f "$DEMO/docker-compose.demo.yml" \
  up -d --no-deps --wait --wait-timeout 300 --scale activity-service=1 activity-service

cat <<INFO

Performance Lab stopped (Compose project: ${PROJECT}).
  Kept: all application data and the monitoring volumes (perf-prometheus-data, perf-grafana-data).
  Removed: the lab containers, the published port 127.0.0.1:8084, the fault switch.
Start again with scripts/perf-lab-up.sh.
INFO
