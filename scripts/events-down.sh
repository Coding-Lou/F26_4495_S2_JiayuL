#!/usr/bin/env bash
# Stops the event-driven lab's own services (kafka-exporter, notification-service, Kafka Connect, Kafka).
#
#   scripts/events-down.sh
#
# What it does NOT do: it removes no volume (kafka-data keeps the topics), drops no replication slot or
# publication, deletes no database, and leaves postgres and activity-service running (activity-service keeps
# its event-driven settings; registration never depends on Kafka). While Kafka Connect is stopped the
# replication slots are inactive and PostgreSQL retains their WAL: restart soon (scripts/events-up.sh), and
# watch pg_cdc_slot_retained_bytes / pg_cdc_slot_safe_wal_size_bytes. Never drop a slot as a shortcut.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
PERF="$ROOT/deploy/perf-lab"
EVENTS="$ROOT/deploy/event-driven"
ENV_DEMO="$DEMO/.env.demo"
ENV_PERF="$PERF/.env.perf"
ENV_EVENTS="$EVENTS/.env.events"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-outdoor-demo}"

case "${1:-}" in
  "") ;;
  -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
  *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
esac

docker info >/dev/null 2>&1 || { echo "Docker is not running; nothing to stop." >&2; exit 1; }
[ -f "$ENV_DEMO" ] || { echo "deploy/local-demo/.env.demo is missing: nothing to do."; exit 0; }

# The overlay requires its variables at parse time; use placeholders when the generated files do not exist.
ENVS=(--env-file "$ENV_DEMO")
if [ -f "$ENV_PERF" ]; then ENVS+=(--env-file "$ENV_PERF"); else export PERF_LAB_KEY=unused PERF_GRAFANA_ADMIN_PASSWORD=unused PERF_PG_RO_PASSWORD=unused; fi
if [ -f "$ENV_EVENTS" ]; then ENVS+=(--env-file "$ENV_EVENTS"); else export DEBEZIUM_DB_PASSWORD=unused; fi
ev_compose() {
  docker compose "${ENVS[@]}" -f "$DEMO/docker-compose.demo.yml" -f "$PERF/docker-compose.perf.yml" \
    -f "$EVENTS/docker-compose.events.yml" --profile monitoring --profile init "$@"
}

echo "Stopping notification-service, Kafka exporter, Kafka Connect and Kafka (data is kept)..."
ev_compose stop notification-service kafka-exporter kafka-connect kafka 2>/dev/null || true
ev_compose rm -f kafka-init connector-init notification-service kafka-exporter kafka-connect kafka 2>/dev/null || true

cat <<INFO

Event-driven lab stopped (Compose project: ${COMPOSE_PROJECT_NAME}).
  Kept: kafka-data volume (topics), postgres (with logical replication), activity-service, the replication
        slots dbz_cache_slot / dbz_outbox_slot (inactive now: PostgreSQL retains their WAL, capped at 2 GB).
Start again with scripts/events-up.sh.
INFO
