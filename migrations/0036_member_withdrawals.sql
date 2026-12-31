-- 2026-12-31 회원 탈퇴 · 30일 유예(복구 가능) · 자동 파기 — member_withdrawals
--  · users 에 탈퇴 상태 컬럼 추가
--      withdraw_status  : NULL(정상) / 'pending'(탈퇴 유예 중)
--      withdrawn_at     : 탈퇴 신청 시각(ms)
--      purge_at         : 유예 만료 = 완전 파기 예정 시각(ms) — 탈퇴 신청 + 30일
--      withdraw_reason  : 탈퇴 사유(선택)
--      last_login_at    : 마지막 로그인 시각(ms) — 탈퇴 즉시 NULL 로 정리
--  · member_withdrawals : 탈퇴 신청 한 건마다 한 행.
--      유예 중에는 복구를 위해 원본 이름·전화(phone · name)를 두고, 파기(purged)하면 NULL 로 지우고
--      마스킹 값(name_masked · phone_masked)만 감사·통계용으로 남긴다.
--      source: app(앱 탈퇴) · admin(관리자 강제 탈퇴) · mail(이메일 요청)
--      status: pending(유예중) · restored(복구) · purged(탈퇴완료)
--  · withdraw_tickets   : 탈퇴한 번호로 OTP 확인 뒤 '복구 / 새 가입'을 고를 때 쓰는 10분짜리 1회용 티켓(해시만 저장)
--  · functions/_lib/schema.ts ensurePlatformSchema 도 같은 컬럼·테이블을 지연 생성한다(마이그레이션 전 DB 도 동작).
ALTER TABLE users ADD COLUMN withdraw_status TEXT;
ALTER TABLE users ADD COLUMN withdrawn_at INTEGER;
ALTER TABLE users ADD COLUMN purge_at INTEGER;
ALTER TABLE users ADD COLUMN withdraw_reason TEXT;
ALTER TABLE users ADD COLUMN last_login_at INTEGER;

CREATE TABLE IF NOT EXISTS member_withdrawals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT,                                    -- 복구용 원본 이름 (유예 중에만 · 파기/복구 후 NULL)
  phone TEXT,                                   -- 복구용 원본 휴대폰 번호 (유예 중에만 · 파기/복구 후 NULL)
  name_masked TEXT NOT NULL DEFAULT '',         -- 홍*동
  phone_masked TEXT NOT NULL DEFAULT '',        -- 010-****-5678
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'admin', 'mail')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'restored', 'purged')),
  requested_at INTEGER NOT NULL,
  purge_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_member_withdrawals_status ON member_withdrawals(status, purge_at);
CREATE INDEX IF NOT EXISTS idx_member_withdrawals_phone ON member_withdrawals(phone);
CREATE INDEX IF NOT EXISTS idx_member_withdrawals_user ON member_withdrawals(user_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_member_withdrawals_requested ON member_withdrawals(requested_at DESC);

CREATE TABLE IF NOT EXISTS withdraw_tickets (
  ticket_hash TEXT PRIMARY KEY,
  withdrawal_id TEXT NOT NULL REFERENCES member_withdrawals(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_withdraw_tickets_expires ON withdraw_tickets(expires_at);
