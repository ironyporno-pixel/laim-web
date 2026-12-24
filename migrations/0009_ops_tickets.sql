-- 운영 콘솔(/ops-k9m2/) 바로 입장용 1회용 티켓
-- 앱 마이페이지의 '관리자 콘솔'을 누르면 로그인 세션이 있는 관리자에게
-- POST /api/admin/ops-ticket 으로 60초짜리 티켓을 발급해 /ops-k9m2/#t=<ticket> 으로 넘긴다.
-- 콘솔은 POST /api/admin/ops-ticket/claim 으로 이 티켓을 한 번만 세션 토큰과 바꾼다.
-- 저장소에는 SHA-256 해시만 두고, 교환 시 바로 삭제된다.

CREATE TABLE IF NOT EXISTS ops_tickets (
  ticket_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_tickets_expires ON ops_tickets(expires_at);
CREATE INDEX IF NOT EXISTS idx_ops_tickets_user ON ops_tickets(user_id);
