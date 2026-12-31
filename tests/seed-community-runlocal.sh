#!/bin/bash
# 로컬 wrangler pages dev + D1 로 '커뮤니티 가상 글 100건(기존 30 손질 + 새 글 70) · 댓글 344건 · 걷어내기' 검증
# 사용: bash tests/seed-community-runlocal.sh
set -uo pipefail
WT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH=/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false
NODE=/workspace/tools/node/bin/node
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
PERSIST=/workspace/tmp/seed-community-persist
PORT=8795
LOG=/workspace/tmp/seed-community-pages
OUT=/workspace/tmp/seed-community-test
mkdir -p "$OUT"

rm -rf "$PERSIST"; mkdir -p "$PERSIST"
cp "$WT/wrangler.toml" "$OUT/wrangler.toml.bak"
PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  cp "$OUT/wrangler.toml.bak" "$WT/wrangler.toml"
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
d1raw() {
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER \
    d1 execute laim-db --local --persist-to "$PERSIST" --json --command "$1" 2>/dev/null
}
d1() {
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER d1 execute laim-db --local --persist-to "$PERSIST" --file "$1"
}
run_sql() {
  local f="$1" label="$2"
  if ! d1 "$f" > "$OUT/d1.log" 2>&1; then
    echo "[d1 failed: $label]"; tail -30 "$OUT/d1.log"; exit 1
  fi
  if ! grep -q "executed successfully" "$OUT/d1.log"; then
    echo "[d1 not ok: $label]"; tail -30 "$OUT/d1.log"; exit 1
  fi
}
qnum() {
  d1raw "$1" | python3 -c "
import sys, json
raw = sys.stdin.read()
i = raw.find('[')
d = json.loads(raw[i:])
print(d[0]['results'][0]['$2'])
"
}
qdump() {
  local sql="$1" out="$2"
  d1raw "$sql" | python3 -c "
import sys, json
raw = sys.stdin.read()
i = raw.find('[')
d = json.loads(raw[i:])
json.dump(d[0]['results'], open('$out', 'w', encoding='utf-8'), ensure_ascii=False)
"
}

for f in migrations/*.sql; do run_sql "$f" "$f"; done
echo "[1/9 d1 schema applied: $(ls migrations/*.sql | wc -l) files]"
run_sql tests/fixtures/seed-existing-30-users.sql "existing-30"
run_sql scripts/seed-100-members.sql "seed-100 (1st)"
run_sql scripts/seed-100-members.sql "seed-100 (2nd, idempotent)"
USERS=$(qnum "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'" n)
[ "$USERS" = "100" ] || { echo "[expected 100 seed users, got $USERS]"; exit 1; }
echo "[2/9 seed users: $USERS]"

# 기존 라이브 데이터 — seed 글 30 · 댓글 76 + 실제 사용자 글 1 · 댓글 1
run_sql tests/fixtures/seed-existing-community.sql "existing-community (30 posts + 76 comments + real)"
echo "[3/9 existing live community fixture: posts=$(qnum "SELECT COUNT(*) AS n FROM community_posts" n) comments=$(qnum "SELECT COUNT(*) AS n FROM community_comments" n)]"

# 새 글 70 + 댓글 268 + 좋아요 665 (2회 → 멱등)
run_sql scripts/seed-community-posts.sql "seed-community (1st)"
qnum "SELECT COUNT(*) AS n FROM community_posts WHERE id LIKE 'seedc-%'" n > "$OUT/after1.posts"
qnum "SELECT COUNT(*) AS n FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%'" n > "$OUT/after1.comments"
qnum "SELECT COUNT(*) AS n FROM community_likes WHERE post_id LIKE 'seedc-%'" n > "$OUT/after1.likes"
run_sql scripts/seed-community-posts.sql "seed-community (2nd, idempotent)"
qnum "SELECT COUNT(*) AS n FROM community_posts WHERE id LIKE 'seedc-%'" n > "$OUT/after2.posts"
qnum "SELECT COUNT(*) AS n FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%'" n > "$OUT/after2.comments"
qnum "SELECT COUNT(*) AS n FROM community_likes WHERE post_id LIKE 'seedc-%'" n > "$OUT/after2.likes"
P1=$(cat "$OUT/after1.posts"); P2=$(cat "$OUT/after2.posts")
C1=$(cat "$OUT/after1.comments"); C2=$(cat "$OUT/after2.comments")
L1=$(cat "$OUT/after1.likes"); L2=$(cat "$OUT/after2.likes")
echo "[4/9 seed-community 1st: posts=$P1 comments=$C1 likes=$L1 · 2nd: posts=$P2 comments=$C2 likes=$L2]"
[ "$P1" = "70" ] && [ "$C1" = "268" ] && [ "$L1" = "665" ] || { echo "[unexpected seedc counts]"; exit 1; }
[ "$P1" = "$P2" ] && [ "$C1" = "$C2" ] && [ "$L1" = "$L2" ] || { echo "[seed not idempotent]"; exit 1; }

# 기존 30건 · 댓글 76건 손질 + 동네 분산 + 기존 글 좋아요 (2회 → 멱등)
run_sql scripts/update-seed-community.sql "update-seed-community (1st)"
T1=$(qnum "SELECT COUNT(*) AS n FROM community_posts" n); TC1=$(qnum "SELECT COUNT(*) AS n FROM community_comments WHERE deleted_at IS NULL" n); TL1=$(qnum "SELECT COUNT(*) AS n FROM community_likes" n)
run_sql scripts/update-seed-community.sql "update-seed-community (2nd, idempotent)"
T2=$(qnum "SELECT COUNT(*) AS n FROM community_posts" n); TC2=$(qnum "SELECT COUNT(*) AS n FROM community_comments WHERE deleted_at IS NULL" n); TL2=$(qnum "SELECT COUNT(*) AS n FROM community_likes" n)
echo "[5/9 after update 1st: total posts=$T1 comments=$TC1 likes=$TL1 · 2nd: posts=$T2 comments=$TC2 likes=$TL2]"
[ "$T1" = "101" ] && [ "$TC1" = "345" ] || { echo "[expected 100 community posts + 1 real / 344 + 1 real comments, got $T1 / $TC1]"; exit 1; }
[ "$T1" = "$T2" ] && [ "$TC1" = "$TC2" ] && [ "$TL1" = "$TL2" ] || { echo "[update not idempotent]"; exit 1; }

# 실제 사용자가 seedc 글·댓글에 남긴 반응(좋아요·찜·신고·댓글) → 걷어낼 때 함께 사라져야 함
run_sql tests/fixtures/seed-community-reactions.sql "seed-community-reactions"

# 구조 검사용 DB 덤프 (전체 100건 기준)
qdump "SELECT p.id, p.author_id, p.cat, p.anon, p.process, p.market_category, p.price, p.title, p.body, p.images_json, p.likes, p.created_at, p.closed_at, u.name AS author_name, u.dong AS author_dong, u.processes AS author_processes FROM community_posts p LEFT JOIN users u ON u.id = p.author_id ORDER BY p.id" "$OUT/db-posts.json"
qdump "SELECT id, post_id, author_id, body, created_at, deleted_at FROM community_comments WHERE deleted_at IS NULL ORDER BY id" "$OUT/db-comments.json"
qdump "SELECT post_id, user_id, created_at FROM community_likes ORDER BY post_id, user_id" "$OUT/db-likes.json"
qdump "SELECT id, name, dong, processes FROM users WHERE id LIKE 'seed-%' ORDER BY id" "$OUT/db-users.json"
echo "[6/9 db dumps written → $OUT]"

env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= $NODE -r /workspace/zstd-shim.js $WRANGLER pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" > "$LOG.log" 2>&1 &
PID=$!

for i in $(seq 1 160); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then break; fi
  if ! kill -0 "$PID" 2>/dev/null; then echo "[pages dev exited early]"; tail -30 "$LOG.log"; exit 1; fi
  sleep 0.5
  if [ "$i" = "160" ]; then echo "[pages dev not ready]"; tail -40 "$LOG.log"; exit 1; fi
done
echo "[7/9 pages dev ready :$PORT]"

CF_TEST_BASE="http://127.0.0.1:$PORT" CF_TEST_WT="$WT" CF_TEST_OUT="$OUT" \
  python3 "$WT/tests/seed-community-api-test.py" seed || exit 1
echo "[8/9 seed-phase checks done]"

# 걷어내기
run_sql scripts/clear-seed-community.sql "clear-community"
qc() { qnum "$1" n; }
{
  echo "{"
  echo "\"seedcPosts\": $(qc "SELECT COUNT(*) AS n FROM community_posts WHERE id LIKE 'seedc-%'"),"
  echo "\"seedcComments\": $(qc "SELECT COUNT(*) AS n FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%'"),"
  echo "\"seedcLikes\": $(qc "SELECT COUNT(*) AS n FROM community_likes WHERE post_id LIKE 'seedc-%'"),"
  echo "\"seedcFavorites\": $(qc "SELECT COUNT(*) AS n FROM community_favorites WHERE post_id LIKE 'seedc-%'"),"
  echo "\"seedcReports\": $(qc "SELECT COUNT(*) AS n FROM reports WHERE target_id LIKE 'seedc-%'"),"
  echo "\"seedUsers\": $(qc "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'"),"
  echo "\"seedPosts\": $(qc "SELECT COUNT(*) AS n FROM community_posts WHERE id GLOB 'seed-post-*'"),"
  echo "\"seedComments\": $(qc "SELECT COUNT(*) AS n FROM community_comments WHERE id GLOB 'seed-cmt-*'"),"
  echo "\"realUsers\": $(qc "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'u_local_real_%'"),"
  echo "\"realPosts\": $(qc "SELECT COUNT(*) AS n FROM community_posts WHERE id = 'cp_local_real_001'"),"
  echo "\"realComments\": $(qc "SELECT COUNT(*) AS n FROM community_comments WHERE id = 'cc_local_real_001'"),"
  echo "\"totalPosts\": $(qc "SELECT COUNT(*) AS n FROM community_posts"),"
  echo "\"totalComments\": $(qc "SELECT COUNT(*) AS n FROM community_comments WHERE deleted_at IS NULL"),"
  echo "\"totalLikes\": $(qc "SELECT COUNT(*) AS n FROM community_likes"),"
  echo "\"totalFavorites\": $(qc "SELECT COUNT(*) AS n FROM community_favorites"),"
  echo "\"totalReports\": $(qc "SELECT COUNT(*) AS n FROM reports")"
  echo "}"
} > "$OUT/after-clear-counts.json"

run_sql scripts/clear-seed-community.sql "clear-community (2nd)"
AFTER2=$(qnum "SELECT COUNT(*) AS n FROM community_posts WHERE id LIKE 'seedc-%'" n)
SEEDUSERS2=$(qnum "SELECT COUNT(*) AS n FROM users WHERE id LIKE 'seed-%'" n)
echo "[9/9 clear 2nd: seedc posts=$AFTER2 · seed users=$SEEDUSERS2]"
[ "$AFTER2" = "0" ] && [ "$SEEDUSERS2" = "100" ] || { echo "[clear not idempotent]"; exit 1; }

CF_TEST_BASE="http://127.0.0.1:$PORT" CF_TEST_WT="$WT" CF_TEST_OUT="$OUT" \
  python3 "$WT/tests/seed-community-api-test.py" clear || exit 1
