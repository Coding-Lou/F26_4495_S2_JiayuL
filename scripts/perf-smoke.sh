#!/usr/bin/env bash
# Quick end-to-end check of the Performance & Reliability Lab against the RUNNING Local Demo stack.
#
#   scripts/perf-smoke.sh
#
# Starts the orchestrator when it is not running, runs a short S01 (10 users, 20 seats) and S03 (20 concurrent
# joins of one user), waits for each to finish, prints the run ids and a status table, and exits non-zero unless
# every run is PASS. Honors COMPOSE_PROJECT_NAME (default outdoor-demo) and PERF_LAB_PORT (default 8099).
# With --cache it runs the short cache checks instead: C01 (cold), C02 (warm), C06 (stale rebuild race) and C12.
# With --events it runs the event-driven smoke instead: E01 (CDC end to end) and E02 (rolled-back transaction).
# Results land in perf-lab/results/<runId>/ (git-ignored).
set -u
# shellcheck disable=SC1090
. "$(dirname "$0")/_perf-orchestrator.sh"
ensure_orchestrator || exit 2
if [ "${1:-}" = "--events" ]; then
  node "$ROOT/perf-lab/server/cli.js" events --only E01,E02
elif [ "${1:-}" = "--cache" ]; then
  node "$ROOT/perf-lab/server/cli.js" cache --only C01,C02,C06,C12
else
  node "$ROOT/perf-lab/server/cli.js" smoke
fi
