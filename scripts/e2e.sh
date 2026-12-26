#!/usr/bin/env bash
# Start a throwaway local instance with a simulated board, run the end-to-end
# script against it, and stop it. Nothing here touches Cloudflare or a board.
set -euo pipefail
cd "$(dirname "$0")/.."

PORT="${PORT:-8791}"
STATE="$(mktemp -d)"
LOG="$STATE/wrangler.log"

npx wrangler dev --port "$PORT" --var ALLOW_SIMULATED_BOARDS:true --var UPDATE_CHECK:false --persist-to "$STATE" >"$LOG" 2>&1 &
SERVER=$!
cleanup() {
  kill "$SERVER" 2>/dev/null || true
  wait "$SERVER" 2>/dev/null || true
  rm -rf "$STATE"
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if curl -fsS "http://localhost:$PORT/health" >/dev/null 2>&1; then
    BASE="http://localhost:$PORT" node test/e2e.mjs
    exit 0
  fi
  sleep 1
done

echo "The local server did not start. Its log:" >&2
cat "$LOG" >&2
exit 1
