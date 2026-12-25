-- 라임(LAIM) D1 스키마 v12 — 운영 콘솔 확장 (회원 정지 · 관리자 작업 로그 · 로그인 실패 제한)
--
--  · users.banned_at     : 정지 시작 시각(ms). NULL 이면 정지 아님
--  · users.banned_until  : 정지 종료 시각(ms). banned_at 이 있고 banned_until 이 NULL 이면 영구 정지
--  · users.banned_reason : 정지 사유
--  · admin_logs          : 관리자 작업 로그 (회원 정지/해제/삭제 · 공고/구직글/신고 처리 · 공지·푸시 발송 · 샘플 정리 · 신고 채팅 열람 · 인증 심사 · 커뮤니티 삭제)
--  · admin_login_attempts: 관리자 로그인 실패 시각 (IP 해시별 10분에 5회 제한)
--
-- ※ ALTER TABLE 은 이 파일에서 한 번만 실행한다.
--    함수 쪽 ensurePlatformSchema() (functions/_lib/schema.ts) 가 같은 보강을 지연 실행으로 대신하므로
--    이 파일을 먼저 돌리지 않아도 콘솔은 바로 동작한다. 지연 보강이 먼저 컬럼을 만든 뒤라면 ALTER 문은 건너뛰면 된다.

ALTER TABLE users ADD COLUMN banned_at INTEGER;
ALTER TABLE users ADD COLUMN banned_until INTEGER;
ALTER TABLE users ADD COLUMN banned_reason TEXT;

CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id TEXT NOT NULL,
  admin_name TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS admin_login_attempts (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_ip ON admin_login_attempts(ip_hash, at);
