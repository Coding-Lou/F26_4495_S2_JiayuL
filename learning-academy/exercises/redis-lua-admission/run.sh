#!/usr/bin/env bash
# Checks an admission script against a throwaway Redis 7 container.
#
#   ./run.sh                    # checks ./admit.lua (your work)
#   ./run.sh solution/admit.lua # checks the reference solution
#
# Needs only Docker: redis-cli runs inside the container. The container is removed on exit.
set -euo pipefail

cd "$(dirname "$0")"
SCRIPT="${1:-admit.lua}"
CONTAINER="academy-lua-admission-$$"
FAILURES=0

if [[ ! -f "$SCRIPT" ]]; then
  echo "No such script: $SCRIPT" >&2
  exit 2
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker is not running. Start Docker and try again." >&2
  exit 2
fi

cleanup() { docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

echo "Starting a throwaway redis:7 container ($CONTAINER)..."
docker run -d --rm --name "$CONTAINER" redis:7 >/dev/null

cli() { docker exec -i "$CONTAINER" redis-cli "$@"; }

for _ in $(seq 1 50); do
  if [[ "$(cli PING 2>/dev/null || true)" == "PONG" ]]; then break; fi
  sleep 0.1
done

if ! SHA="$(cli -x SCRIPT LOAD < "$SCRIPT")" || [[ ! "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Redis refused to load $SCRIPT:" >&2
  echo "$SHA" >&2
  exit 1
fi
echo "Loaded $SCRIPT as $SHA"
echo

check() { # name expected actual
  if [[ "$2" == "$3" ]]; then
    printf '  PASS  %s\n' "$1"
  else
    printf '  FAIL  %s (expected %s, got %s)\n' "$1" "$2" "$3"
    FAILURES=$((FAILURES + 1))
  fi
}
admit() { cli EVALSHA "$SHA" 2 seats admitted "$1"; }

echo "1. The example from the exercise (1 seat)"
cli DEL seats admitted >/dev/null; cli SET seats 1 >/dev/null
check "admit(u1) -> 0 admitted"  0 "$(admit u1)"
check "admit(u1) -> 2 duplicate" 2 "$(admit u1)"
check "admit(u2) -> 1 full"      1 "$(admit u2)"
check "counter is 0"             0 "$(cli GET seats)"
check "set is {u1}"              1 "$(cli SCARD admitted)"

echo "2. Missing counter"
cli DEL seats admitted >/dev/null
check "admit(u1) -> 3 not ready"        3 "$(admit u1)"
check "counter was NOT created"         0 "$(cli EXISTS seats)"
check "nothing was added to the set"    0 "$(cli SCARD admitted)"

echo "3. 200 concurrent clients, 10 seats"
cli DEL seats admitted >/dev/null; cli SET seats 10 >/dev/null
RESULTS="$(docker exec "$CONTAINER" sh -c "for i in \$(seq 1 200); do redis-cli EVALSHA $SHA 2 seats admitted user-\$i & done; wait")"
check "exactly 10 admitted"  10  "$(grep -cx 0 <<<"$RESULTS" || true)"
check "exactly 190 full"     190 "$(grep -cx 1 <<<"$RESULTS" || true)"
check "counter is 0"         0   "$(cli GET seats)"
check "set size is 10"       10  "$(cli SCARD admitted)"

echo "4. One user, 20 concurrent clients"
cli DEL seats admitted >/dev/null; cli SET seats 10 >/dev/null
RESULTS="$(docker exec "$CONTAINER" sh -c "for i in \$(seq 1 20); do redis-cli EVALSHA $SHA 2 seats admitted same-user & done; wait")"
check "exactly 1 admitted"    1  "$(grep -cx 0 <<<"$RESULTS" || true)"
check "19 duplicates"         19 "$(grep -cx 2 <<<"$RESULTS" || true)"
check "counter is 9"          9  "$(cli GET seats)"

echo
if [[ "$FAILURES" -eq 0 ]]; then
  echo "All checks passed."
else
  echo "$FAILURES check(s) failed."
  exit 1
fi
