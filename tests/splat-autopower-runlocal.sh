#!/bin/bash
# 로컬 wrangler pages dev + 목(SaladCloud/GPU 게이트웨이)으로 걷며 3D 스캔 자동 전원·보관 통합 테스트
# 사용: bash /workspace/tmp/splat-autopower-runlocal.sh 0   (R2 없음 — D1 대체 보관)
#       bash /workspace/tmp/splat-autopower-runlocal.sh 1   (로컬 R2 바인딩 — .splat + .ply)
set -uo pipefail
MODE="${1:-0}"
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
W="/workspace/tools/node/bin/node -r /workspace/zstd-shim.js /workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js"
PERSIST="/workspace/tmp/splat-autopower-persist-$MODE"
PERSIST2="/workspace/tmp/splat-autopower-persist-nokey-$MODE"
MOCK_PORT=$((8891 + MODE))
PORT=$((8791 + MODE))
PORT2=$((8795 + MODE))
LOG="/workspace/tmp/splat-autopower-pages-$MODE";

rm -rf "$PERSIST" "$PERSIST2"
python3 "$WT/tests/splat-autopower-mock.py" --port "$MOCK_PORT" > "/workspace/tmp/splat-autopower-mock-$MODE.log" 2>&1 &
MOCK_PID=$!
sleep 0.6

cp "$WT/wrangler.toml" "/workspace/tmp/splat-autopower-wrangler.toml.bak-$MODE"
PID=""
PID2=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  [ -n "$PID2" ] && kill "$PID2" 2>/dev/null
  kill "$MOCK_PID" 2>/dev/null
  cp "/workspace/tmp/splat-autopower-wrangler.toml.bak-$MODE" "$WT/wrangler.toml"
  wait 2>/dev/null
  return 0
}
trap restore EXIT

# 로컬 테스트용 최소 설정 (원격 DO · AI 바인딩은 뺀다)
cat > "$WT/wrangler.toml" <<'TOML'
name = "laim-web"
compatibility_date = "2026-12-21"
pages_build_output_dir = "."

[[d1_databases]]
binding = "DB"
database_name = "laim-db"
database_id = "f4e531f6-b6dc-4095-9dc8-aaba38e58246"
TOML
if [ "$MODE" = "1" ]; then
  cat >> "$WT/wrangler.toml" <<'TOML'

[[r2_buckets]]
binding = "SPLAT_RESULTS"
bucket_name = "laim-splat-results-test"
TOML
fi

wait_ready() {
  local port="$1" pid="$2" log="$3"
  for i in $(seq 1 140); do
    if curl -sf -m 1 "http://127.0.0.1:$port/api/splat/jobs" > /dev/null 2>&1; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$log"; exit 1; fi
    sleep 0.5
  done
  echo "[pages dev not ready :$port]"; tail -40 "$log"; exit 1
}

# ── pages dev #1 — SALAD_API_KEY 포함 (Flow A~G) ──
cd "$WT"
env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $W pages dev . --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  --binding "SPLAT_API_URL=http://127.0.0.1:$MOCK_PORT" \
  --binding "SPLAT_API_TOKEN=test-gpu-token" \
  --binding "SALAD_API_KEY=test-salad-key" \
  --binding "SALAD_API_BASE=http://127.0.0.1:$MOCK_PORT/salad" \
  > "$LOG-$PORT.log" 2>&1 &
PID=$!
wait_ready "$PORT" "$PID" "$LOG-$PORT.log"
echo "[pages dev ready :$PORT mode=$MODE]"

SPLAT_TEST_BASE="http://127.0.0.1:$PORT" \
SPLAT_TEST_MOCK="http://127.0.0.1:$MOCK_PORT" \
SPLAT_TEST_DB_DIR="$PERSIST/v3/d1/miniflare-D1DatabaseObject" \
SPLAT_TEST_R2="$MODE" \
python3 "$WT/tests/splat-autopower-api-test.py"
RC=$?
kill "$PID" 2>/dev/null
wait "$PID" 2>/dev/null
PID=""
if [ "$RC" != "0" ]; then exit "$RC"; fi

# ── pages dev #2 — SALAD_API_KEY 없음 (Flow H) ──
env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $W pages dev . --port "$PORT2" --ip 127.0.0.1 --persist-to "$PERSIST2" \
  --binding "SPLAT_API_URL=http://127.0.0.1:$MOCK_PORT" \
  --binding "SPLAT_API_TOKEN=test-gpu-token" \
  --binding "SALAD_API_BASE=http://127.0.0.1:$MOCK_PORT/salad" \
  > "$LOG-$PORT2.log" 2>&1 &
PID2=$!
wait_ready "$PORT2" "$PID2" "$LOG-$PORT2.log"
echo "[pages dev ready :$PORT2 (no SALAD_API_KEY)]"

SPLAT_TEST_BASE="http://127.0.0.1:$PORT2" \
SPLAT_TEST_MOCK="http://127.0.0.1:$MOCK_PORT" \
SPLAT_TEST_DB_DIR="$PERSIST2/v3/d1/miniflare-D1DatabaseObject" \
SPLAT_TEST_R2="$MODE" \
python3 "$WT/tests/splat-autopower-api-test.py" --nokey
RC=$?
exit "$RC"
