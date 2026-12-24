-- 견적 스튜디오 관리자 계정(대표 owner · 운영자 operator) · 로그인 세션 · 로그인 실패 제한.
-- 기존 테이블·데이터는 건드리지 않고 새 테이블만 추가한다.
--  · quote_admin           : 관리자 계정. user_id 는 소문자로 정규화해 저장(대소문자 구분 없음).
--                            pw_hash 는 PBKDF2-SHA256(10만 회, 사용자별 salt) — functions/_lib/auth.ts 의 hashPin.
--  · quote_admin_session   : 로그인 세션. token 에는 Bearer 토큰의 SHA-256 해시(64자리 hex)만 저장한다.
--                            원문 토큰은 로그인 응답으로 한 번만 내려간다. 만료 30일.
--  · quote_admin_login_attempt : 같은 IP 의 최근 로그인 실패 시각 — 1시간 10회 제한에만 쓰고, 오래된 행은 로그인 때 지운다.
CREATE TABLE IF NOT EXISTS quote_admin (
  user_id TEXT PRIMARY KEY,
  pw_salt TEXT NOT NULL,
  pw_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('owner','operator')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS quote_admin_session (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_admin_session_user ON quote_admin_session(user_id);
CREATE INDEX IF NOT EXISTS idx_quote_admin_session_exp ON quote_admin_session(expires_at);

CREATE TABLE IF NOT EXISTS quote_admin_login_attempt (
  ip_hash TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_quote_admin_attempt_ip ON quote_admin_login_attempt(ip_hash, at);
