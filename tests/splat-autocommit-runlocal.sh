#!/bin/bash
# 로컬 wrangler pages dev + 목 GPU 게이트웨이로 'GPU ready 뒤 서버 자동 commit · ready 상태 저장 · 기동 중 업로드 TTL 연장' 통합 검증
# 사용: bash tests/splat-autocommit-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/splat-autocommit-persist
MOCK_PORT=8898
PORT=8797
LOG=/workspace/tmp/splat-autocommit-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"
python3 "$WT/tests/splat-autopower-mock.py" --port "$MOCK_PORT" > /workspace/tmp/splat-autocommit-mock.log 2>&1 &
MOCK_PID=$!
sleep 0.6

cp "$WT/wrangler.toml" /workspace/tmp/splat-autocommit-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  kill "$MOCK_PID" 2>/dev/null
  cp /workspace/tmp/splat-autocommit-wrangler.toml.bak "$WT/wrangler.toml"
  wait 2>/dev/null
  return 0
}
trap restore EXIT

cat > "$WT/wrangler.toml" <<'TOML'
name = "laim-web"
compatibility_date = "2026-12-21"
pages_build_output_dir = "."

[[d1_databases]]
binding = "DB"
database_name = "laim-db"
database_id = "f4e531f6-b6dc-4095-9dc8-aaba38e58246"
TOML

cd "$WT"
for f in migrations/*.sql; do
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db \
    --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/splat-autocommit-d1.log 2>&1
  if ! grep -q "executed successfully" /workspace/tmp/splat-autocommit-d1.log; then
    echo "[d1 init failed: $f]"; tail -30 /workspace/tmp/splat-autocommit-d1.log; exit 1
  fi
done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  --binding "SPLAT_API_URL=http://127.0.0.1:$MOCK_PORT" \
  --binding "SPLAT_API_TOKEN=test-gpu-token" \
  --binding "SALAD_API_KEY=test-salad-key" \
  --binding "SALAD_API_BASE=http://127.0.0.1:$MOCK_PORT/salad" \
  > "$LOG-$PORT.log" 2>&1 &
PID=$!

for i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/splat/uploads" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG-$PORT.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "140" ]; then echo "[pages dev not ready]"; tail -40 "$LOG-$PORT.log"; exit 1; fi
done
echo "[pages dev ready :$PORT]"

SPLAT_TEST_BASE="http://127.0.0.1:$PORT" \
SPLAT_TEST_MOCK="http://127.0.0.1:$MOCK_PORT" \
SPLAT_TEST_PERSIST="$PERSIST" \
python3 "$WT/tests/splat-autocommit-api-test.py"
RC=$?
exit "$RC"
