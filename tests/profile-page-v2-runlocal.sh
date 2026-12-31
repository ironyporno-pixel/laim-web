#!/bin/bash
# 로컬 wrangler pages dev + 빈 D1 로 '개인 프로필 페이지 v2 API' 통합 검증
# 사용: bash tests/profile-page-v2-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/profile-page-v2-persist
PORT=8798
LOG=/workspace/tmp/profile-page-v2-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"
cp "$WT/wrangler.toml" /workspace/tmp/profile-page-v2-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp /workspace/tmp/profile-page-v2-wrangler.toml.bak "$WT/wrangler.toml"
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
    --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/profile-page-v2-d1.log 2>&1
  if ! grep -q "executed successfully" /workspace/tmp/profile-page-v2-d1.log; then
    echo "[d1 init failed: $f]"; tail -30 /workspace/tmp/profile-page-v2-d1.log; exit 1
  fi
done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  > "$LOG.log" 2>&1 &
PID=$!

for i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "140" ]; then echo "[pages dev not ready]"; tail -40 "$LOG.log"; exit 1; fi
done
echo "[pages dev ready :$PORT]"

PP2_TEST_BASE="http://127.0.0.1:$PORT" PP2_TEST_PERSIST="$PERSIST" \
  python3 "$WT/tests/profile-page-v2-api-test.py"
RC=$?
exit $RC
