#!/usr/bin/env bash
# Smoke test of the running Local Demo's Group Events (discovery, detail, join,
# fulfilment, duplicate, My events, cancel, ineligible events, a one-seat race,
# and the admin-only permissions), through the edge, as the demo accounts.
# It cancels every registration it makes and creates no events.
#
#   scripts/demo-verify.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
ENV_FILE="$DEMO/.env.demo"
[ -f "$ENV_FILE" ] || ENV_FILE="$DEMO/.env.demo.example"

docker compose --env-file "$ENV_FILE" -f "$DEMO/docker-compose.demo.yml" --profile seed \
  run --rm demo-seed python -u /seed/verify.py
