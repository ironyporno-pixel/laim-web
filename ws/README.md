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

## 배포

```bash
cd ws
npx wrangler deploy
```

- 무료 플랜에서 동작합니다(SQLite 백엔드 DO + Hibernation 이라 유휴 연결은 duration 과금 없음).
- D1 `laim-db` 바인딩 `DB` 는 workers.dev 예비 경로의 티켓 검증에만 씁니다.
- 마이그레이션: `migrations/0002_ws_tickets.sql`
- 되돌리기: `npx wrangler delete` (Worker·DO 삭제) 후 `laim-web/wrangler.toml` 의 `[[durable_objects.bindings]]` 제거.
