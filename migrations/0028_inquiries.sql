-- 라임(LAIM) 1:1 문의함 (2026-12-30)
--
--  · 앱 마이 탭 → '1:1 문의하기' 에서 로그인한 사용자가 문의를 남기고(GET /api/inquiries/mine · POST /api/inquiries),
--    운영 콘솔 '1:1 문의함' 패널(/ops-k9m2)에서 답변한다(/api/admin/inquiries …).
--  · 상태: open(답변 대기) → answered(답변 완료 · admin_reply · replied_at) → closed(종료)
--  · ※ 0027 은 빌드 25 의 3D 스캔 공유 링크(scan_shares) 가 쓰므로 이 마이그레이션 번호는 0028 이다.
--  · functions/_lib/inquiries.ts 의 ensureInquiriesSchema() 가 첫 요청에 같은 DDL 을 지연 실행한다(멱등) —
--    이 파일을 미리 돌리지 않아도 동작한다.

CREATE TABLE IF NOT EXISTS inquiries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  contact_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  admin_reply TEXT NOT NULL DEFAULT '',
  replied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_inquiries_user ON inquiries(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inquiries_status ON inquiries(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inquiries_created ON inquiries(created_at DESC);
