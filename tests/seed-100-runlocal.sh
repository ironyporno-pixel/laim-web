#!/bin/bash
# 로컬 wrangler pages dev + D1 로 '가상 회원 100명 시드 + 공개 프로필 API' 검증
# 사용: bash tests/seed-100-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/seed-100-persist
PORT=8793
LOG=/workspace/tmp/seed-100-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"
cp "$WT/wrangler.toml" /workspace/tmp/seed-100-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp /workspace/tmp/seed-100-wrangler.toml.bak "$WT/wrangler.toml"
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
d1() {
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db --local --persist-to "$PERSIST" --file "$1"
}
run_sql() {
  local f="$1" label="$2"
  if ! d1 "$f" > /workspace/tmp/seed-100-d1.log 2>&1; then
    echo "[d1 failed: $label]"; tail -30 /workspace/tmp/seed-100-d1.log; exit 1
  fi
  if ! grep -q "executed successfully" /workspace/tmp/seed-100-d1.log; then
    echo "[d1 not ok: $label]"; tail -30 /workspace/tmp/seed-100-d1.log; exit 1
  fi
}

for f in migrations/*.sql; do run_sql "$f" "$f"; done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"
run_sql tests/fixtures/seed-existing-30-users.sql "existing-30"
run_sql scripts/seed-100-members.sql "seed-100 (1st)"
run_sql scripts/seed-100-members.sql "seed-100 (2nd, idempotent)"
run_sql tests/fixtures/profile-test-data.sql "profile-test-data"

CNT=$(env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db --local --persist-to "$PERSIST" --json --command "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'" 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print(d[0]['results'][0]['n'])")
echo "[seed users after 2 runs: $CNT]"
if [ "$CNT" != "100" ]; then echo "[expected 100 seed users, got $CNT]"; exit 1; fi

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" > "$LOG.log" 2>&1 &
PID=$!

for i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "140" ]; then echo "[pages dev not ready]"; tail -40 "$LOG.log"; exit 1; fi
done
echo "[pages dev ready :$PORT]"

CF_TEST_BASE="http://127.0.0.1:$PORT" \
  python3 "$WT/tests/seed-100-api-test.py"
