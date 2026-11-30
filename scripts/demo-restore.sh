#!/usr/bin/env bash
# Puts the Local Demo's Group Events back to their starting state between
# rehearsals. Nothing is deleted: it uses the product's own APIs (as the
# demo-admin organizer and the demo / demo2 participants).
#
#   scripts/demo-restore.sh
#
# What it does (deploy/local-demo/seed/seed.py, restore mode):
#   - cancels the seats `demo` and `demo2` hold on the open "Demo:" examples
#     (their own registrations; the full example keeps both seats);
#   - creates a fresh copy of any example whose dates have passed or no longer
#     fit it (for example "Registration opens soon" once it has opened);
#   - reports seats held by other accounts; those are never touched.
# Other data (Plans, Memories, gear, accounts) is not read or changed.
# The stack must be running (scripts/demo-up.sh). Set COMPOSE_PROJECT_NAME the
# same way you did for demo-up.sh if you used a separate project name.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEMO="$ROOT/deploy/local-demo"
ENV_FILE="$DEMO/.env.demo"
[ -f "$ENV_FILE" ] || ENV_FILE="$DEMO/.env.demo.example"

docker compose --env-file "$ENV_FILE" -f "$DEMO/docker-compose.demo.yml" --profile seed \
  run --rm -e DEMO_RESTORE=1 demo-seed
