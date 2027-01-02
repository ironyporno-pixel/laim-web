#!/bin/bash
# 로컬 wrangler pages dev + D1 로 인증 센터 보강(4차) — 건설기초안전교육 이수증(safety) · 국세청 사업자 상태조회 골격 통합 검증 (2027-01-02)
# 사용: bash tests/shop-admin-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/.tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/.tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/shop-verif-persist
PORT=8793
LOG=/workspace/tmp/shop-verif-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST" /workspace/tmp

cp "$WT/wrangler.toml" /workspace/tmp/shop-verif-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp /workspace/tmp/shop-verif-wrangler.toml.bak "$WT/wrangler.toml"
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
    --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/shop-verif-d1.log 2>&1
  if ! grep -q "executed successfully" /workspace/tmp/shop-verif-d1.log; then
    echo "[d1 init failed: $f]"; tail -30 /workspace/tmp/shop-verif-d1.log; exit 1
  fi
done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  --binding NTS_API_KEY=test-nts-key --binding NTS_API_BASE=http://127.0.0.1:8791 \
  > "$LOG-$PORT.log" 2>&1 &
PID=$!

for i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG-$PORT.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "140" ]; then echo "[pages dev not ready]"; tail -40 "$LOG-$PORT.log"; exit 1; fi
done
echo "[pages dev ready :$PORT]"

VERIF_BASE="http://127.0.0.1:$PORT" \
VERIF_PERSIST="$PERSIST" \
python3 "$WT/tests/verifications-nts-test.py"
RC=$?
exit "$RC"
