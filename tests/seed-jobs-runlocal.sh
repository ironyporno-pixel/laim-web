#!/bin/bash
# 로컬 wrangler pages dev + D1 로 '구인 100건 · 구직 100건 시드' 검증
#   사용: bash tests/seed-jobs-runlocal.sh
#   단계: 마이그레이션 → 기존 회원 30 + 신규 70(총 100) → seed-jobs-100.sql 2회(멱등) → DB 검증
#         → clear-seed-jobs-100.sql 로 걷어내기 확인 → seed-jobs-100.sql 다시 적용 → pages dev → API 검증
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/seed-jobs-persist
PORT=8794
LOG=/workspace/tmp/seed-jobs-pages

rm -rf "$PERSIST"; mkdir -p "$PERSIST"
cp "$WT/wrangler.toml" /workspace/tmp/seed-jobs-wrangler.toml.bak
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp /workspace/tmp/seed-jobs-wrangler.toml.bak "$WT/wrangler.toml"
  wait 2>/dev/null
  return 0
}
trap restore EXIT

# 로컬 테스트용 최소 설정 (원격 DO · AI · R2 바인딩은 뺀다)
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
d1q() {  # d1q "<SQL>" → 결과 JSON 한 줄 (숫자 하나만 뽑을 때)
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db \
    --local --persist-to "$PERSIST" --json --command "$1" 2>/dev/null \
    | python3 -c "import sys,json; d=json.load(sys.stdin); r=d[0]['results']; print(list(r[0].values())[0] if r else '')"
}
run_sql() {
  local f="$1" label="$2"
  if ! env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db \
      --local --persist-to "$PERSIST" --file "$f" > /workspace/tmp/seed-jobs-d1.log 2>&1; then
    echo "[d1 failed: $label]"; tail -30 /workspace/tmp/seed-jobs-d1.log; exit 1
  fi
  if ! grep -q "executed successfully" /workspace/tmp/seed-jobs-d1.log; then
    echo "[d1 not ok: $label]"; tail -30 /workspace/tmp/seed-jobs-d1.log; exit 1
  fi
}

for f in migrations/*.sql; do run_sql "$f" "$f"; done
echo "[d1 schema applied: $(ls migrations/*.sql | wc -l) files]"
run_sql tests/fixtures/seed-existing-30-users.sql "existing-30"
run_sql scripts/seed-100-members.sql "seed-100 members"
# 시드 2회 적용 — 멱등 확인(같은 id 를 덮어쓸 뿐 늘지 않아야 한다)
run_sql scripts/seed-jobs-100.sql "seed-jobs (1st)"
run_sql scripts/seed-jobs-100.sql "seed-jobs (2nd, idempotent)"
echo "[시드 2회 적용 후: jobs=$(d1q "SELECT COUNT(*) FROM jobs WHERE id LIKE 'seed-job-%'") · seekers=$(d1q "SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%'")]"

# ── DB 검증 (pages dev 띄우기 전) ──
SEED_JOBS_TEST_PERSIST="$PERSIST" SEED_JOBS_TEST_WT="$WT" NODE_BIN="$NODE" WRANGLER_CLI="$WRANGLER" \
  python3 "$WT/tests/seed-jobs-api-test.py" --phase db
DB_RC=$?

# ── 걷어내기 스크립트 확인: 시드 글만 0 이 되고 회원 100명·커뮤니티는 그대로 ──
echo "[clear 확인]"
run_sql scripts/clear-seed-jobs-100.sql "clear-seed-jobs-100"
CLR_FAIL=0
check_zero() { local v; v=$(d1q "$1"); if [ "$v" = "0" ]; then echo "  PASS  $2 (0)"; else echo "  FAIL  $2 → $v"; CLR_FAIL=1; fi; }
check_zero "SELECT COUNT(*) FROM jobs WHERE id LIKE 'seed-job-%'" "걷어낸 뒤 구인 시드 0"
check_zero "SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%'" "걷어낸 뒤 구직 시드 0"
check_zero "SELECT COUNT(*) FROM favorites WHERE job_id LIKE 'seed-job-%'" "걷어낸 뒤 구인 찜 0"
USERS_LEFT=$(d1q "SELECT COUNT(*) FROM users WHERE id LIKE 'seed-%'")
if [ "$USERS_LEFT" = "100" ]; then echo "  PASS  걷어낸 뒤 회원 100명 그대로"; else echo "  FAIL  회원 $USERS_LEFT"; CLR_FAIL=1; fi

# 다시 시드 적용 (API 검증용)
run_sql scripts/seed-jobs-100.sql "seed-jobs (re-apply)"
RE_N=$(d1q "SELECT COUNT(*) FROM jobs WHERE id LIKE 'seed-job-%'")
RE_S=$(d1q "SELECT COUNT(*) FROM seeker_posts WHERE id LIKE 'seed-seeker-%'")
if [ "$RE_N" = "100" ] && [ "$RE_S" = "100" ]; then echo "  PASS  걷어낸 뒤 다시 적용 → 구인 100 · 구직 100"; else echo "  FAIL  재적용 구인 $RE_N · 구직 $RE_S"; CLR_FAIL=1; fi

# ── 로컬 pages dev ──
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

CF_TEST_BASE="http://127.0.0.1:$PORT" SEED_JOBS_TEST_PERSIST="$PERSIST" SEED_JOBS_TEST_WT="$WT" \
  python3 "$WT/tests/seed-jobs-api-test.py" --phase api
API_RC=$?

echo
if [ "$DB_RC" = "0" ] && [ "$API_RC" = "0" ] && [ "$CLR_FAIL" = "0" ]; then
  echo "[seed-jobs-runlocal] 전체 통과 (DB 단계 PASS · clear 확인 PASS · API 단계 PASS)"
  exit 0
else
  echo "[seed-jobs-runlocal] 실패 있음 (DB_RC=$DB_RC API_RC=$API_RC CLR_FAIL=$CLR_FAIL)"
  exit 1
fi
