-- 실시간 채팅(WebSocket) 연결용 1회용 티켓
-- 브라우저 WebSocket 은 Authorization 헤더를 못 넣으므로, 로그인한 클라이언트가
-- POST /api/ws-ticket 로 60초짜리 티켓을 받아 ?ticket=... 으로 연결한다.
-- 저장소에는 SHA-256 해시만 두고, 연결 시 한 번 쓰이고 바로 삭제된다.

CREATE TABLE IF NOT EXISTS ws_tickets (
  ticket_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ws_tickets_expires ON ws_tickets(expires_at);
