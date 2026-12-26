# laim-ws — 라임 실시간 채팅 Worker (Durable Object)

`laim-web` 의 Cloudflare Pages Functions(`/api/*`)와 함께 쓰는 실시간(WebSocket) Worker 입니다.
Cloudflare Pages 는 Durable Object 를 직접 정의할 수 없어서, DO 클래스(`RoomHub`)만 이 Worker 에 두고
Pages Functions 가 `ROOM_HUB` 바인딩으로 부릅니다.

## 구조

- **Durable Object `RoomHub`** — 사용자 1명당 1개(`user:<userId>`). 그 사용자의 WebSocket 연결을
  WebSocket Hibernation API 로 유지하고, `POST /notify` 로 받은 이벤트를 연결된 모든 소켓에 즉시 보냅니다.
- **WebSocket 입구** — `GET /api/ws?ticket=<1회용 티켓>`
  - `laim.co.kr/api/ws` 는 `laim-web/functions/api/ws.ts` 가 티켓(`ws_tickets` 테이블, 60초·1회용)을 검증한 뒤
    `ROOM_HUB` DO 로 업그레이드 요청을 넘깁니다.
  - `laim-ws.<계정>.workers.dev/api/ws?ticket=...` 예비 경로는 이 Worker 가 D1 에서 직접 티켓을 검증합니다.
- **티켓 발급** — `POST https://laim.co.kr/api/ws-ticket` (Bearer 세션 토큰) → `{ ticket, expiresAt }`
- **통화 오디오 중계**(2026-12-26 · 빌드 22) — 같은 `RoomHub` 클래스를 통화 1건당 `call:<callId>` 인스턴스로 쓴다(새 DO 클래스·마이그레이션 없음).
  - 입구: `GET /api/call-ws?ticket=<1회용 티켓>&callId=<callId>` · workers.dev 예비 경로도 같은 경로(`/api/call-ws`)로 이 Worker 가 티켓과 `calls` 참여자·`status='active'` 를 직접 확인한다.
  - DO 는 소켓 2개(발신·수신)만 받고, 바이너리 프레임(16kHz·16bit·mono PCM 100ms=3200바이트)을 상대 소켓으로 그대로 중계한다. 텍스트 프레임은 `ping`/`pong` 만.
  - 연결 시 `ready` → `{type:'call-peers', count}` · 소켓이 끊기면 남은 한 명에게 `{type:'call-peer-left'}`. 통화 소켓은 attachment `{kind:'call'}` 로 채팅 소켓(`user:<id>`)과 구분한다.
- **걷며 3D 스캔 GPU 유휴 자동 끄기 cron** (2026-12-26) — `[triggers] crons = ["* * * * *"]`(매분) + `scheduled()` 핸들러가 `POST https://laim.co.kr/api/splat/server/reap` 을 한 번 부른다.
  - Pages Functions 에는 cron trigger 가 없어서 이미 배포된 이 Worker 의 cron 을 쓴다. 로직·키(`SALAD_API_KEY`)·임대·잡 상태는 전부 Pages 쪽(`functions/_lib/splatPower.ts` · D1)에 있고, 이 Worker 는 방아쇠만 당긴다.
  - 잡(queued/running)이 실행 중이면 절대 끄지 않고, 잡이 없고 임대(lease)가 끝났거나 기동이 12분을 넘겼을 때만 SaladCloud `…/laim-splat-gpu/stop` 로 내린다.
  - 부를 주소는 wrangler secret `SPLAT_REAP_URL` 로 바꿀 수 있다(테스트 목용).

## 배포

```bash
cd ws
npx wrangler deploy
```

- 무료 플랜에서 동작합니다(SQLite 백엔드 DO + Hibernation 이라 유휴 연결은 duration 과금 없음).
- D1 `laim-db` 바인딩 `DB` 는 workers.dev 예비 경로의 티켓 검증에만 씁니다.
- 마이그레이션: `migrations/0002_ws_tickets.sql`
- 되돌리기: `npx wrangler delete` (Worker·DO 삭제) 후 `laim-web/wrangler.toml` 의 `[[durable_objects.bindings]]` 제거.

## 채팅 영상 30일 만료 정리 (2026-12-26)

- `scheduled` 핸들러가 매일 UTC 18:00(KST 03:00) 에 D1 `chat_media` 의 `expires_at <= now` 행을 100건씩 지우며 R2(`CHAT_MEDIA`) 객체를 함께 삭제합니다.
- `ws/wrangler.toml` 의 `[[r2_buckets]] CHAT_MEDIA` · `[triggers] crons = ["0 18 * * *"]` 는 R2 버킷을 만든 뒤 주석을 풀어 켭니다. 바인딩이 없으면 핸들러는 아무 일도 하지 않습니다.
- 검증: `laim-web/tests/chat-media-sweep.test.mjs` (가짜 env 로 3케이스).
