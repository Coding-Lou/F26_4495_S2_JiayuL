#!/usr/bin/env bash
# Starts the Local Demo and adds example data once.
#
#   scripts/demo-up.sh            reuse the images that exist, build only the missing ones
#   scripts/demo-up.sh --build    rebuild the images (unchanged layers come from the cache)
#   scripts/demo-up.sh --dev      backends in Docker, the frontend on the Vite dev server
#   scripts/demo-up.sh --no-seed  with any of the above: do not add example data
#
# The default start does NOT rebuild: it runs the code that was built into the
# existing images. After you change a service or the frontend, run it with --build
# (the script warns when source files are newer than their image).
#
# Needs Docker with Compose v2. Configuration: deploy/local-demo/.env.demo.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
ENV_FILE="$DEMO/.env.demo"
START_TIME=$(date +%s)

BUILD=0
DEV=0
SEED=1
for arg in "$@"; do
  case "$arg" in
    --build) BUILD=1 ;;
    --dev) DEV=1 ;;
    --no-seed) SEED=0 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (see --help)" >&2; exit 2 ;;
  esac
done

COMPOSE_FILES=(-f "$DEMO/docker-compose.demo.yml")
[ "$DEV" = 1 ] && COMPOSE_FILES+=(-f "$DEMO/docker-compose.dev.yml")
compose() {
  docker compose --env-file "$ENV_FILE" "${COMPOSE_FILES[@]}" "$@"
}

if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker Desktop (or the Docker daemon) and try again." >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  cp "$DEMO/.env.demo.example" "$ENV_FILE"
  echo "Created deploy/local-demo/.env.demo from the example."
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
WEB_PORT="${DEMO_WEB_PORT:-3000}"
KC_PORT="${DEMO_KEYCLOAK_PORT:-8181}"
TAG="${IMAGE_TAG:-local}"

# --- Docker memory preflight ---------------------------------------------------
# A Docker VM that runs out of memory swaps, and then everything (builds, Keycloak's
# first start, the databases) becomes many times slower. Warn; never stop anything.
MEM_BYTES=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
MEM_GIB=$(( MEM_BYTES / 1073741824 ))
echo "Docker has ${MEM_GIB} GiB of memory and $(docker info --format '{{.NCPU}}' 2>/dev/null || echo '?') CPUs."
OTHER=$(docker ps --format '{{.Names}}' | grep -v '^outdoor-\(rc\|demo\)-' || true)
if [ -n "$OTHER" ]; then
  echo "Other containers are running and share that memory:"
  # shellcheck disable=SC2086
  docker stats --no-stream --format '  {{.Name}}  {{.MemUsage}}  {{.CPUPerc}} CPU' $OTHER 2>/dev/null | head -8 || true
fi
if [ "$MEM_GIB" -gt 0 ] && [ "$MEM_GIB" -lt 6 ]; then
  echo "WARNING: less than 6 GiB for Docker. Raise it in Docker Desktop (Settings > Resources) or the demo will be slow." >&2
elif [ -n "$OTHER" ]; then
  echo "NOTE: if the start is slow, stop the containers above (or give Docker more memory); a full VM swaps."
fi

# --- Which images exist, and are they current? -----------------------------------
if stat -f %m / >/dev/null 2>&1; then STAT_BSD=1; STAT_FMT=(-f %m); else STAT_BSD=0; STAT_FMT=(-c %Y); fi
newest_source() {
  # Newest modification time (epoch) of the files that go into an image.
  find "$1" -type f ! -path '*/node_modules/*' ! -path '*/target/*' ! -path '*/dist/*' \
       ! -path '*/e2e/*' ! -path '*/.local-storage/*' ! -name '.DS_Store' ! -name '.env*' \
       ! -name '*.local' ! -name '*.log' -print0 \
    | xargs -0 stat "${STAT_FMT[@]}" 2>/dev/null | sort -n | tail -1
}
image_epoch() {
  local created
  created=$(docker image inspect -f '{{.Created}}' "$1" 2>/dev/null) || return 1
  created="${created%%.*}"; created="${created%Z}"
  if [ "$STAT_BSD" = 1 ]; then date -u -j -f '%Y-%m-%dT%H:%M:%S' "$created" +%s
  else date -u -d "${created}Z" +%s; fi
}
show_time() { if [ "$STAT_BSD" = 1 ]; then date -r "$1" '+%Y-%m-%d %H:%M'; else date -d "@$1" '+%Y-%m-%d %H:%M'; fi; }

report_images() {
  local svc dir img built src missing=0 stale=0
  echo "Images (tag :$TAG):"
  for svc in user-service trail-service recommendation-service memory-service plan-service activity-service frontend; do
    if [ "$svc" = frontend ]; then dir="$ROOT/Project/Frontend"; else dir="$ROOT/Project/Backend/$svc"; fi
    img="outdoor/$svc:$TAG"
    if built=$(image_epoch "$img"); then
      src=$(newest_source "$dir"); src="${src:-0}"
      if [ "$src" -gt "$built" ]; then
        printf '  %-24s built %s   STALE: source changed %s\n' "$svc" "$(show_time "$built")" "$(show_time "$src")"
        stale=$((stale + 1))
      else
        printf '  %-24s built %s   current\n' "$svc" "$(show_time "$built")"
      fi
    else
      printf '  %-24s not built yet   will be built now\n' "$svc"
      missing=$((missing + 1))
    fi
  done
  if [ "$BUILD" = 1 ]; then
    echo "--build: rebuilding; unchanged layers are reused from the Docker cache."
  elif [ "$stale" -gt 0 ]; then
    echo "WARNING: $stale image(s) are older than their source. This start runs the OLD code."
    echo "         Run scripts/demo-up.sh --build to test your changes."
  elif [ "$missing" -eq 0 ]; then
    echo "Reusing the existing images (no rebuild). After changing code, run with --build."
  fi
}

if [ "$DEV" = 0 ]; then
  report_images
else
  echo "--dev: starting PostgreSQL, Redis, Keycloak and the six backend services in Docker;"
  echo "       the frontend runs on the Vite dev server (http://localhost:5173)."
  if lsof -nP -iTCP:5173 -sTCP:LISTEN >/dev/null 2>&1; then
    echo "Port 5173 is already in use (another Vite server?). Stop it, then run --dev again." >&2
    exit 1
  fi
  if [ -z "$(compose ps --status running -q user-service 2>/dev/null || true)" ]; then
    for port in 8081 8082 8083 8084 8085 8086; do
      if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
        echo "Port $port is already in use on this machine (a service started with mvn?)." >&2
        echo "Stop it, then run --dev again: the Docker backends are published on 8081-8086." >&2
        exit 1
      fi
    done
  fi
fi

UP_BUILD=()
[ "$BUILD" = 1 ] && UP_BUILD=(--build)
UP_TARGETS=()
if [ "$DEV" = 1 ]; then
  UP_TARGETS=(postgres redis keycloak external-mocks user-service trail-service recommendation-service memory-service plan-service activity-service)
fi

echo "Starting the demo..."
# Start the database first: a demo volume created before Group Events existed has
# no activity_db (the init scripts run only on an empty volume). Add it once,
# without touching anything else.
compose up -d --wait --wait-timeout 300 postgres
if ! compose exec -T postgres psql -U "${POSTGRES_USER:-outdoor}" -d postgres -Atc \
     "SELECT 1 FROM pg_database WHERE datname = 'activity_db'" | grep -q 1; then
  compose exec -T postgres psql -q -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-outdoor}" -d postgres \
    -c "CREATE DATABASE activity_db"
  echo "Created the missing activity_db (Group Events)."
fi

# On a small or emulated machine (Apple Silicon runs PostGIS under emulation) a service can
# lose the database while everything starts at once and be restarted by Compose; `--wait`
# then reports it unhealthy even though it recovers. One more `up --wait` waits for the
# recovered state, so a transient start does not fail the script.
if ! compose up -d ${UP_BUILD[@]+"${UP_BUILD[@]}"} --wait --wait-timeout 900 ${UP_TARGETS[@]+"${UP_TARGETS[@]}"}; then
  echo "A service was reported unhealthy while starting; waiting once more for it to recover..."
  compose up -d --wait --wait-timeout 600 ${UP_TARGETS[@]+"${UP_TARGETS[@]}"}
fi

if [ "$DEV" = 1 ]; then
  echo "Allowing the Vite dev origin for sign-in..."
  compose --profile seed run --rm -T \
    -e KEYCLOAK_ADMIN="${KEYCLOAK_ADMIN:-admin}" -e KEYCLOAK_ADMIN_PASSWORD="${KEYCLOAK_ADMIN_PASSWORD:-admin-demo}" \
    demo-seed python -u /seed/dev_setup.py
  echo
  echo "Backends are up on http://localhost:8081 ... 8086 (Docker). Example data is added by a"
  echo "normal start (scripts/demo-up.sh) and kept in the demo volumes; --dev does not seed."
  echo "Demo accounts: demo / ${DEMO_USER_PASSWORD:-demo-password} (also demo2, demo-admin)."
  echo "Stop the backends later with scripts/demo-down.sh."
  echo
  cd "$ROOT/Project/Frontend"
  if [ ! -d node_modules ]; then
    echo "Installing frontend dependencies (npm ci)..."
    npm ci --no-audit --no-fund
  fi
  echo "Starting Vite on http://localhost:5173 (Ctrl-C stops Vite; the Docker backends keep running)..."
  VITE_KEYCLOAK_URL="http://localhost:${KC_PORT}" VITE_KEYCLOAK_REALM=outdoor-trip VITE_KEYCLOAK_CLIENT_ID=outdoor-web \
    exec npm run dev
fi

if [ "$SEED" = 1 ]; then
  echo "Adding example data..."
  compose --profile seed run --rm demo-seed
  compose exec -T postgres psql -q -v ON_ERROR_STOP=1 \
    -U "${POSTGRES_USER:-outdoor}" -d plan_db \
    -v owner_subject="${DEMO_USER_ID:-0d3c2a9e-6f41-4b8a-9c2d-5e7f1a2b3c4d}" \
    -f /demo-seed/past-plans.sql
fi

ELAPSED=$(( $(date +%s) - START_TIME ))
cat <<INFO

Outdoor Trip Companion (Local Demo) is running (ready in ${ELAPSED} s).

  Application     http://localhost:${WEB_PORT}
  Demo accounts   demo / ${DEMO_USER_PASSWORD:-demo-password}   (example gear, Plans, Memories)
                  demo2 / ${DEMO_USER_PASSWORD:-demo-password}  (empty account)
                  demo-admin / ${DEMO_USER_PASSWORD:-demo-password}  (Group Events organizer: role event-admin)
                  or create a new account from the sign-in page
  Keycloak admin  http://localhost:${KC_PORT}/admin  (${KEYCLOAK_ADMIN:-admin} / ${KEYCLOAK_ADMIN_PASSWORD:-admin-demo})

Smoke test: scripts/demo-verify.sh     Restore Group Events: scripts/demo-restore.sh
Stop with scripts/demo-down.sh (data is kept).
INFO
