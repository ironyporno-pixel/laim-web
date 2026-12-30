#!/bin/bash
# 로컬 wrangler pages dev + D1 로 '3D 스캔 원격 공유 링크(/api/scans/shares · /s/:token)' 통합 검증
# 사용: bash tests/scan-share-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/.tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/.tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/tour-share-persist
PORT=8796
LOG=/workspace/tmp/tour-share-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"

cp "$WT/wrangler.toml" /workspace/tmp/scan-share-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp /workspace/tmp/scan-share-wrangler.toml.bak "$WT/wrangler.toml"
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
    --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/scan-share-d1.log 2>&1
  if ! grep -q "executed successfully" /workspace/tmp/scan-share-d1.log; then
    echo "[d1 init failed: $f]"; tail -30 /workspace/tmp/scan-share-d1.log; exit 1
  fi
done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  > "$LOG-$PORT.log" 2>&1 &
PID=$!

for i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG-$PORT.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "140" ]; then echo "[pages dev not ready]"; tail -40 "$LOG-$PORT.log"; exit 1; fi
done
echo "[pages dev ready :$PORT]"

TOUR_SHARE_TEST_BASE="http://127.0.0.1:$PORT" \
TOUR_SHARE_TEST_DB_DIR="$PERSIST/v3/d1/miniflare-D1DatabaseObject" \
python3 "$WT/tests/tour-share-api-test.py"
RC=$?
exit "$RC"
