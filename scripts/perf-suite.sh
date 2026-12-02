#!/usr/bin/env bash
# Runs the lab scenarios S01-S08 one after another against the RUNNING Local Demo stack and prints a table.
#
#   scripts/perf-suite.sh                  defaults (about 5-10 minutes)
#   scripts/perf-suite.sh --large          also the 1000-user / 100-seat flash crowd (S02)
#   scripts/perf-suite.sh --only S01,S03   only these scenarios
#   scripts/perf-suite.sh --events         the event-driven experiments E01-E18 (E15 switches the invalidation mode and restores CDC; needs scripts/events-up.sh with
#                                          ACTIVITY_READ_CACHE_INVALIDATION_MODE=CDC and two replicas); combine with --only E01,E04,
#                                          --repeat 3 (each experiment three times) and --no-wait (by default each run first waits
#                                          up to 5 minutes for a 1-minute host load average below 8; the load is recorded)
#   scripts/perf-suite.sh --cache          the cache experiments C01-C12 instead (about 30 minutes; C05, C07, C10, C11 need
#                                          scripts/perf-lab-up.sh --instances 2); combine with --only C06,C07 or C04-200
#
# Defaults: S01 20 users/100 seats; S02 200 users/10 seats; S03 100 concurrent joins; S04 100 virtual users on
# 2 events (modest: ramp 5 s, hold 20 s); S05 case A and case B; S06 10 admitted users; S07 20 users x 4 events;
# S08 10 seats and 3 races. S04 and S05/S06 report BLOCKED (with the reason) when k6 or the consumer fault
# switch is not available. Exit code 0 only when every run is PASS. Honors COMPOSE_PROJECT_NAME and PERF_LAB_PORT.
set -u
# shellcheck disable=SC1090
. "$(dirname "$0")/_perf-orchestrator.sh"
ensure_orchestrator || exit 2
if [ "${1:-}" = "--events" ]; then
  shift
  node "$ROOT/perf-lab/server/cli.js" events "$@"
elif [ "${1:-}" = "--cache" ]; then
  shift
  node "$ROOT/perf-lab/server/cli.js" cache "$@"
else
  node "$ROOT/perf-lab/server/cli.js" suite "$@"
fi
