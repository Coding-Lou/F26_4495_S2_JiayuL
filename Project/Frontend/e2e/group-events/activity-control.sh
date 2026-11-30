#!/bin/bash
# Restarts ONLY the activity-service process this script started (tracked in a pid file),
# with the registration poller on or off. Used by run.mjs scenario 10.
#   activity-control.sh poller-off | poller-on | stop
# Required env: E2E_ACTIVITY_BACKEND_ROOT (the Project/Backend directory of a checkout of
#   branch Dev_Capstone_Final or any tree that holds activity-service; the main Project/Backend works), E2E_RUN_DIR (writable dir for
#   the log and pid file), POSTGRES_USER, POSTGRES_PASSWORD. Optional: E2E_MVN (mvn path).
# The first call may also adopt a running service: put its launcher PID in $E2E_RUN_DIR/activity.pid.
set -u
: "${E2E_ACTIVITY_BACKEND_ROOT:?}" "${E2E_RUN_DIR:?}"
PIDFILE="$E2E_RUN_DIR/activity.pid"
LOG="$E2E_RUN_DIR/activity-service.log"
MVN="${E2E_MVN:-mvn}"

stop_own() {
  [ -f "$PIDFILE" ] || return 0
  local pid; pid=$(cat "$PIDFILE")
  pkill -TERM -P "$pid" 2>/dev/null   # the forked application JVM
  kill -TERM "$pid" 2>/dev/null
  for _ in $(seq 1 30); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  rm -f "$PIDFILE"
}

case "${1:-}" in
  stop) stop_own ;;
  poller-on|poller-off)
    stop_own
    [ "$1" = poller-on ] && export ACTIVITY_REGISTRATION_POLLER_ENABLED=true || export ACTIVITY_REGISTRATION_POLLER_ENABLED=false
    cd "$E2E_ACTIVITY_BACKEND_ROOT" || exit 1
    echo "=== restart ($1) $(date -u +%FT%TZ)" >> "$LOG"
    nohup "$MVN" -q -pl activity-service spring-boot:run >> "$LOG" 2>&1 &
    echo $! > "$PIDFILE"
    ;;
  *) echo "usage: $0 poller-on|poller-off|stop" >&2; exit 2 ;;
esac
