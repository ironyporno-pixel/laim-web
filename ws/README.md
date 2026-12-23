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

## 배포

```bash
cd ws
npx wrangler deploy
```

- 무료 플랜에서 동작합니다(SQLite 백엔드 DO + Hibernation 이라 유휴 연결은 duration 과금 없음).
- D1 `laim-db` 바인딩 `DB` 는 workers.dev 예비 경로의 티켓 검증에만 씁니다.
- 마이그레이션: `migrations/0002_ws_tickets.sql`
- 되돌리기: `npx wrangler delete` (Worker·DO 삭제) 후 `laim-web/wrangler.toml` 의 `[[durable_objects.bindings]]` 제거.
