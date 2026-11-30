#!/usr/bin/env bash
# Shared by perf-smoke.sh and perf-suite.sh: makes sure the lab orchestrator answers on 127.0.0.1:$PERF_LAB_PORT.
# Starts it in the background (log in perf-lab/results/orchestrator.log) when it is not running. Bash 3.2 compatible.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PERF_LAB_PORT="${PERF_LAB_PORT:-8099}"
export PERF_LAB_PORT

ensure_orchestrator() {
  if ! command -v node >/dev/null 2>&1; then
    echo "Node.js (22 or newer) is required for the lab orchestrator." >&2
    return 1
  fi
  if curl -fsS -m 3 "http://127.0.0.1:${PERF_LAB_PORT}/api/scenarios" >/dev/null 2>&1; then
    echo "Orchestrator already running on 127.0.0.1:${PERF_LAB_PORT}."
    return 0
  fi
  mkdir -p "$ROOT/perf-lab/results"
  echo "Starting the orchestrator (compose project: ${COMPOSE_PROJECT_NAME:-outdoor-demo}) ..."
  (cd "$ROOT" && nohup node perf-lab/server/index.js >"$ROOT/perf-lab/results/orchestrator.log" 2>&1 &)
  i=0
  while [ "$i" -lt 20 ]; do
    if curl -fsS -m 2 "http://127.0.0.1:${PERF_LAB_PORT}/api/scenarios" >/dev/null 2>&1; then return 0; fi
    sleep 0.5
    i=$((i + 1))
  done
  echo "The orchestrator did not start; see perf-lab/results/orchestrator.log" >&2
  return 1
}
