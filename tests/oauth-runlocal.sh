#!/bin/bash
# 로컬 wrangler pages dev + D1 + 목 공급자(Apple/Google JWKS · 카카오/네이버 user/me)로
# 소셜 로그인(네이티브 SDK) 서버 통합 검증
# 사용: bash tests/oauth-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/oauth-persist
MOCK_PORT=8897
PORT=8797
PORT2=8798
LOG=/workspace/tmp/oauth-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"

cp "$WT/wrangler.toml" /workspace/tmp/oauth-wrangler.toml.bak
PID=""; PID2=""; MOCK_PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  [ -n "$PID2" ] && kill "$PID2" 2>/dev/null
  [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null
  cp /workspace/tmp/oauth-wrangler.toml.bak "$WT/wrangler.toml"
  wait 2>/dev/null
  return 0
}
trap restore EXIT

python3 "$WT/tests/oauth-mock.py" --port "$MOCK_PORT" > /workspace/tmp/oauth-mock.log 2>&1 &
MOCK_PID=$!
sleep 0.8
if ! curl -sf -m 2 "http://127.0.0.1:$MOCK_PORT/apple/keys" > /dev/null; then
  echo "[oauth-mock not ready]"; cat /workspace/tmp/oauth-mock.log; exit 1
fi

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

cd "$WT"
for f in migrations/*.sql; do
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db \
    --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/oauth-d1.log 2>&1
  if ! grep -q "executed successfully" /workspace/tmp/oauth-d1.log; then
    echo "[d1 init failed: $f]"; tail -30 /workspace/tmp/oauth-d1.log; exit 1
  fi
done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"

wait_ready() {
  local port="$1" pid="$2" log="$3"
  for i in $(seq 1 140); do
    if curl -sf -m 1 "http://127.0.0.1:$port/api/health" > /dev/null 2>&1; then return 0; fi
    if ! kill -0 "$pid" 2>/dev/null; then echo "[pages dev exited early]"; tail -40 "$log"; exit 1; fi
    sleep 0.5
  done
  echo "[pages dev not ready :$port]"; tail -40 "$log"; exit 1
}

# pages dev #1 — 구글 클라이언트 ID 포함 (모든 검증)
env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" \
  --binding "APPLE_JWKS_URL=http://127.0.0.1:$MOCK_PORT/apple/keys" \
  --binding "GOOGLE_JWKS_URL=http://127.0.0.1:$MOCK_PORT/google/certs" \
  --binding "KAKAO_API_BASE=http://127.0.0.1:$MOCK_PORT/kakao" \
  --binding "NAVER_API_BASE=http://127.0.0.1:$MOCK_PORT/naver" \
  --binding "GOOGLE_IOS_CLIENT_ID=test-ios-client.apps.googleusercontent.com" \
  --binding "KAKAO_APP_ID=123456" \
  > "$LOG-$PORT.log" 2>&1 &
PID=$!
wait_ready "$PORT" "$PID" "$LOG-$PORT.log"
echo "[pages dev ready :$PORT]"

# pages dev #2 — 구글 클라이언트 ID 없음 (구글 503 준비 중 · status false)
env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT2" --ip 127.0.0.1 --persist-to "$PERSIST" \
  --binding "APPLE_JWKS_URL=http://127.0.0.1:$MOCK_PORT/apple/keys" \
  --binding "GOOGLE_JWKS_URL=http://127.0.0.1:$MOCK_PORT/google/certs" \
  --binding "KAKAO_API_BASE=http://127.0.0.1:$MOCK_PORT/kakao" \
  --binding "NAVER_API_BASE=http://127.0.0.1:$MOCK_PORT/naver" \
  > "$LOG-$PORT2.log" 2>&1 &
PID2=$!
wait_ready "$PORT2" "$PID2" "$LOG-$PORT2.log"
echo "[pages dev ready :$PORT2 (no google)]"

OAUTH_TEST_BASE="http://127.0.0.1:$PORT" \
OAUTH_TEST_BASE_NOGOOGLE="http://127.0.0.1:$PORT2" \
OAUTH_TEST_MOCK="http://127.0.0.1:$MOCK_PORT" \
OAUTH_TEST_DB_DIR="$PERSIST/v3/d1/miniflare-D1DatabaseObject" \
python3 "$WT/tests/oauth-api-test.py"
RC=$?
exit "$RC"
