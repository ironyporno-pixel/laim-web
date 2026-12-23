-- 라임(LAIM) D1 스키마 v4
-- 휴대폰 번호 + 인증번호(OTP) 로그인·가입 — 비밀번호 없이 번호만으로 가입한다.
CREATE TABLE IF NOT EXISTS phone_otps (
  phone TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL
);
