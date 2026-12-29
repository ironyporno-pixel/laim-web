-- 라임(LAIM) D1 스키마 v24 — 소셜 로그인 (Apple · 카카오 · 네이버 · 구글, 네이티브 SDK)
--   · oauth_identities — 공급자 계정(provider + subject) ↔ 라임 회원(user_id) 연결
--   · oauth_tickets    — 소셜 로그인 뒤 휴대폰 번호 확인(OTP)을 기다리는 30분짜리 가입 티켓 (해시만 저장)
--   · users.email / users.email_verified — 공급자가 검증해 준 이메일. 같은 검증 이메일의 기존 회원에는
--     다음 소셜 로그인 때 자동으로 연결한다 (email_verified = 1 인 회원만 연결 대상).
-- functions/_lib/schema.ts 의 지연 보강(ensurePlatformSchema)과 같은 내용이라, 이 파일을 먼저 돌리지 않아도
-- 첫 요청에서 자동으로 만들어 진다. (ALTER TABLE 은 한 번만 실행해야 하므로 재실행하지 말 것)

CREATE TABLE IF NOT EXISTS oauth_identities (
  provider TEXT NOT NULL,                   -- apple | kakao | naver | google
  subject TEXT NOT NULL,                    -- 공급자가 주는 사용자 고유 식별자
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  picture TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS idx_oauth_identities_user ON oauth_identities(user_id);

CREATE TABLE IF NOT EXISTS oauth_tickets (
  ticket_hash TEXT PRIMARY KEY,             -- 가입 티켓 원문의 SHA-256 (hex)
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  picture TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_oauth_tickets_expires ON oauth_tickets(expires_at);

ALTER TABLE users ADD COLUMN email TEXT;
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
