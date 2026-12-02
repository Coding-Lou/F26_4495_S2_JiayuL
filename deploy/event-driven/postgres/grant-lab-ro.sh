#!/usr/bin/env bash
# Gives the Performance Lab's read-only role perf_ro SELECT on notification_db, with COLUMN-LEVEL grants that
# EXCLUDE the personal columns registration_projection.participant_ref and notification_intents.recipient_ref
# (and the same column of the lab-only table notification_intents_unsafe_lab, created lazily by the service).
# The lab only needs counts and ids by group_event_id. Any earlier table-level grant (and the old default
# privilege) is revoked first. Idempotent; re-run it whenever Flyway or the unsafe lab table adds a table.
#
#   scripts: deploy/event-driven/postgres/grant-lab-ro.sh
#
# Uses the demo's PostgreSQL superuser through "docker compose exec" (no password is read or printed).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
ENV_DEMO="$DEMO/.env.demo"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-outdoor-demo}"

[ -f "$ENV_DEMO" ] || { echo "deploy/local-demo/.env.demo is missing; start the Local Demo first." >&2; exit 1; }
PG_USER="$(grep '^POSTGRES_USER=' "$ENV_DEMO" | cut -d= -f2- | tr -d "\"'" )"
PG_USER="${PG_USER:-outdoor}"
psql_pg() { docker compose --env-file "$ENV_DEMO" -f "$DEMO/docker-compose.demo.yml" exec -T postgres psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" "$@"; }

if ! psql_pg -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname='notification_db'" | grep -q 1; then
  echo "notification_db does not exist yet; run scripts/events-up.sh first." >&2; exit 1
fi
if ! psql_pg -d postgres -Atc "SELECT 1 FROM pg_roles WHERE rolname='perf_ro'" | grep -q 1; then
  echo "Role perf_ro does not exist (the Performance Lab has not been started); nothing to grant."; exit 0
fi

psql_pg -d notification_db <<'SQL'
GRANT CONNECT ON DATABASE notification_db TO perf_ro;
GRANT USAGE ON SCHEMA public TO perf_ro;
-- The earlier version granted table-level SELECT and a default privilege; withdraw both.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM perf_ro;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM perf_ro;
-- Every relation of the schema (tables and views), all columns except the personal ones.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.relname, string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS cols
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relkind IN ('r', 'v', 'm', 'p')
       AND a.attname NOT IN ('participant_ref', 'recipient_ref')
     GROUP BY c.relname
  LOOP
    EXECUTE format('GRANT SELECT (%s) ON public.%I TO perf_ro', r.cols, r.relname);
  END LOOP;
END $$;
SQL
echo "perf_ro: column-level SELECT (without participant_ref / recipient_ref) on notification_db granted ($(psql_pg -d notification_db -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'") tables currently present)."
