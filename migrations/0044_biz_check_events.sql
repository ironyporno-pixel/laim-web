-- 2027-01-02 (4차) 국세청 사업자등록정보 상태조회 확인 기록 · 레이트 리밋 근거
--  · POST /api/verifications/check-biz — 로그인 사용자별 10분 10회 (user_id, created_at 로 센다)
--  · 인증 종류 'safety'(건설기초안전교육 이수증)는 verification_requests.kind 가 CHECK 없는 TEXT 라 표 변경이 필요 없다.
CREATE TABLE IF NOT EXISTS biz_check_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  biz_no TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_biz_check_user_created ON biz_check_events(user_id, created_at);
