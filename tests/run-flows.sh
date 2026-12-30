#!/bin/bash
# 라임(LAIM) 배포 전 자동 흐름 점검 — 한 번에 돌리기
#
#   사용:  bash tests/run-flows.sh
#
# 하는 일
#   1) laim-app 커밋(기본 HEAD)을 Expo 웹으로 내보내 /app 빌드를 만든다 (커밋이 바뀐 뒤 처음 한 번, 약 1분)
#   2) 이 저장소(웹·API·D1 마이그레이션) + 그 /app 빌드를 임시 서버 폴더에 모으고
#   3) 빈 임시 D1 에 migrations/*.sql 을 차례로 넣은 뒤 wrangler pages dev 를 띄운다
#   4) tests/flow-check-e2e.py 로 로그인한 핵심 동선을 실제 브라우저(Playwright)로 눌러 보고, 서버 점검도 한다
#   5) 동선이 깨진 곳을 「어디: 무엇이 안 됐다」 한 줄씩 찍고, 하나라도 실패면 exit code 1 로 끝낸다
#   6) 임시 서버 폴더·임시 D1(테스트 계정·공고·글)은 끝나면 지운다. 실패 화면은 /workspace/tmp/flow-check/shots 에 남는다
#
# 환경 변수(선택)
#   FLOW_APP_REPO  앱 저장소 (기본 /workspace/projects/laim-app)
#   FLOW_APP_REF   앱 점검 기준 커밋 (기본 HEAD · 예: origin/main)
#   FLOW_PORT      로컬 서버 포트 (기본 8799)
#   FLOW_REBUILD=1 앱 웹 빌드를 다시 만든다
#   FLOW_KEEP=1    끝난 뒤 임시 서버 폴더를 남긴다
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
WEB_SRC="$(cd "$SCRIPT_DIR/.." && pwd)"

FC=/workspace/tmp/flow-check
PORT="${FLOW_PORT:-8799}"
APP_REPO="${FLOW_APP_REPO:-/workspace/projects/laim-app}"
APP_REF="${FLOW_APP_REF:-HEAD}"
APP_DIR="$FC/app-export"
SITE="$FC/site"
PERSIST="$FC/persist"
SHOTS="$FC/shots"
LOG="$FC/pages.log"

NODE=/workspace/.tools/node/bin/node
NODE22=/workspace/tools/node/bin/node
[ -x "$NODE22" ] || NODE22="$NODE"
WRANGLER=/workspace/.tools/wrangler-tool/node_modules/wrangler/wrangler-dist/cli.js
ZSTD=/workspace/zstd-shim.js
CHROMIUM_LIBS=/workspace/iqp_build/syslibs/root/usr/lib/x86_64-linux-gnu:/workspace/iqp_build/syslibs/root/lib/x86_64-linux-gnu

export PATH=/workspace/.tools/node/bin:/workspace/tools/node/bin:$PATH
export WRANGLER_SEND_METRICS=false

mkdir -p "$FC" "$SHOTS"
rm -f "$SHOTS"/fail-*.png

# ── 1) 앱 웹 빌드 (Expo 웹 내보내기) ────────────────────────────────
APP_SHA="$(git -C "$APP_REPO" rev-parse "$APP_REF" 2>/dev/null || true)"
if [ -z "$APP_SHA" ]; then
  echo "[준비 실패] 앱 저장소/커밋을 찾지 못했어요: $APP_REPO ($APP_REF)"
  exit 1
fi
if [ "${FLOW_REBUILD:-0}" = "1" ] || [ ! -f "$APP_DIR/index.html" ] || [ "$(cat "$APP_DIR/.stamp" 2>/dev/null)" != "$APP_SHA" ]; then
  echo "[1/4] 앱 웹 빌드 — laim-app ${APP_SHA:0:7} 에서 내보내는 중… (약 1분)"
  SRC="$FC/app-src"
  rm -rf "$SRC" "$APP_DIR"
  mkdir -p "$SRC"
  if ! git -C "$APP_REPO" archive "$APP_REF" | tar -x -C "$SRC"; then
    echo "[준비 실패] 앱 소스를 꺼내지 못했어요 ($APP_REPO $APP_REF)"
    exit 1
  fi
  ln -sfn "$APP_REPO/node_modules" "$SRC/node_modules"
  # 웹 내보내기 설정: 한 HTML 셸(클라이언트 라우팅) · /app 아래 경로
  python3 - "$SRC/app.json" <<'PY'
import json, sys
p = sys.argv[1]
d = json.load(open(p, encoding='utf-8'))
d['expo'].setdefault('web', {})['output'] = 'single'
d['expo'].setdefault('experiments', {})['baseUrl'] = '/app'
json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
PY
  ( cd "$SRC" && CI=1 "$NODE22" "$SRC/node_modules/.bin/expo" export --platform web --max-workers 1 --output-dir "$APP_DIR" ) > "$FC/app-export.log" 2>&1
  if [ ! -f "$APP_DIR/index.html" ]; then
    echo "[준비 실패] 앱 웹 빌드를 만들지 못했어요 — 마지막 줄:"
    tail -15 "$FC/app-export.log"
    exit 1
  fi
  echo "$APP_SHA" > "$APP_DIR/.stamp"
  rm -rf "$SRC"
  echo "      완료 ($(du -sh "$APP_DIR" | cut -f1))"
else
  echo "[1/4] 앱 웹 빌드 — 이미 같은 커밋(${APP_SHA:0:7})으로 만들어 둔 것이 있어요"
fi
if [ ! -f "$APP_DIR/index.html" ]; then
  echo "[준비 실패] 앱 웹 빌드 결과가 비어 있어요 ($APP_DIR)"
  exit 1
fi

# ── 2) 임시 서버 폴더 = 이 웹 저장소 + 방금 만든 /app ───────────────
echo "[2/4] 임시 서버 폴더 준비"
rm -rf "$SITE"
mkdir -p "$SITE"
if ! ( cd "$WEB_SRC" && tar --exclude=.git -cf - . ) | ( cd "$SITE" && tar -xf - ); then
  echo "[준비 실패] 웹 저장소를 임시 폴더로 복사하지 못했어요"
  exit 1
fi
rm -rf "$SITE/app"
cp -a "$APP_DIR" "$SITE/app"
cat > "$SITE/wrangler.toml" <<'TOML'
name = "laim-web"
compatibility_date = "2026-12-21"
pages_build_output_dir = "."

[[d1_databases]]
binding = "DB"
database_name = "laim-db"
database_id = "f4e531f6-b6dc-4095-9dc8-aaba38e58246"
TOML

# ── 3) 빈 임시 D1 에 마이그레이션 + 로컬 서버 ─────────────────────────
echo "[3/4] 임시 DB 준비 (migrations $(ls "$SITE"/migrations/*.sql | wc -l | tr -d ' ')개)"
rm -rf "$PERSIST"
mkdir -p "$PERSIST"
for f in "$SITE"/migrations/*.sql; do
  env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= "$NODE" -r "$ZSTD" "$WRANGLER" d1 execute laim-db \
    --local --persist-to "$PERSIST" --file "$f" > "$FC/d1.log" 2>&1
  if ! grep -q "executed successfully" "$FC/d1.log"; then
    echo "[준비 실패] DB 마이그레이션 실패: $(basename "$f")"
    tail -12 "$FC/d1.log"
    exit 1
  fi
done

PID=""
restore() {
  [ -n "$PID" ] && kill "$PID" 2>/dev/null
  if [ "${FLOW_KEEP:-0}" != "1" ]; then rm -rf "$SITE" "$PERSIST"; fi
  wait 2>/dev/null
  return 0
}
trap restore EXIT

pushd "$SITE" > /dev/null
env CLOUDFLARE_API_TOKEN= CLOUDFLARE_ACCOUNT_ID= "$NODE" -r "$ZSTD" "$WRANGLER" pages dev . \
  --port "$PORT" --ip 127.0.0.1 --persist-to "$PERSIST" > "$LOG" 2>&1 &
PID=$!
popd > /dev/null

READY=0
for _i in $(seq 1 140); do
  if curl -sf -m 1 "http://127.0.0.1:$PORT/api/health" > /dev/null 2>&1; then READY=1; break; fi
  if ! kill -0 "$PID" 2>/dev/null; then break; fi
  sleep 0.5
done
if [ "$READY" != "1" ]; then
  echo "[준비 실패] 로컬 서버가 뜨지 않았어요 — 마지막 줄:"
  tail -20 "$LOG"
  exit 1
fi
echo "      준비 완료 :$PORT"

# ── 4) 흐름 점검 ───────────────────────────────────────────────────
echo "[4/4] 흐름 점검 시작"
echo
FLOW_BASE="http://127.0.0.1:$PORT" \
FLOW_SHOT_DIR="$SHOTS" \
FLOW_PERSIST="$PERSIST" \
LD_LIBRARY_PATH="$CHROMIUM_LIBS${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
python3 "$SITE/tests/flow-check-e2e.py"
RC=$?
echo
if [ "$RC" = "0" ]; then
  echo "흐름 점검 통과 — 실패 화면 없음"
else
  echo "흐름 점검 실패 — 실패 화면 스크린샷: $SHOTS"
fi
exit "$RC"
