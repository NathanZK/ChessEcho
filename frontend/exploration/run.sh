#!/usr/bin/env bash
# Runs exploration lanes, each on a fresh full-stack E2E stack (#967). From frontend/:
#   exploration/run.sh <run-id> <lane-id>...          explore (PROFILE=controls|default, ACTIONS=150)
#   REPLAY_FROM=<run-id> exploration/run.sh <run-id> <lane-id>...   replay that run's traces
# Needs Docker, the backend image chessprobe-backend:e2e and a frontend build (npm run build).
# Only the disposable compose project chessecho-e2e is reset; it never touches a developer database.
set -uo pipefail
cd "$(dirname "$0")/.."
[ $# -ge 2 ] || { sed -n 2,6p "$0"; exit 2; }
run=$1; shift
export RUN_ID=$run JOURNEY_BACKEND=real CHESSPROBE_IMAGE=chessprobe-backend:e2e
out=${EXPLORATION_OUT:-$PWD/exploration-results}/$run
mkdir -p "$out"
compose() { docker compose -p chessecho-e2e -f ../docker-compose.yml -f ../docker-compose.e2e.yml "$@"; }

busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }
# Port 3000 may be another session's server, and 8080/5432 a developer's own stack: refuse rather than stop them.
ours=$(compose ps -q 2>/dev/null)
for port in 3000 8080 5432; do
  if busy $port && { [ $port = 3000 ] || [ -z "$ours" ]; }; then
    echo "port $port is in use by something else; stop it first (this script never stops other servers)"; exit 2
  fi
done
[ -f .next/BUILD_ID ] || { echo "no frontend build: run npm run build first"; exit 2; }
docker image inspect chessprobe-backend:e2e >/dev/null 2>&1 || { echo "missing image chessprobe-backend:e2e (docker build -t chessprobe-backend:e2e ../backend)"; exit 2; }
if ! curl -s -o /dev/null http://localhost:8085; then
  node ../scripts/test-double/server.js >"$out/test-double.log" 2>&1 &
  double=$!
  trap 'kill $double 2>/dev/null' EXIT
  sleep 1
fi

status=0
for lane in "$@"; do
  mkdir -p "$out/$lane"
  compose down -v >/dev/null 2>&1
  if ! compose up -d --no-build postgres app >"$out/$lane/compose.txt" 2>&1; then
    echo "=== $lane: infrastructure: the stack did not start (see $out/$lane/compose.txt)"; status=1; continue
  fi
  for _ in $(seq 120); do curl -s -o /dev/null http://localhost:8080/api/me && break; sleep 1; done
  echo "=== $lane"
  npx playwright test -c exploration lanes.spec.ts fen.spec.ts -g "$lane" 2>&1 | tail -30 || status=1
  compose logs --no-color app >"$out/$lane/backend.txt" 2>&1
done
compose down -v >/dev/null 2>&1
exit $status
