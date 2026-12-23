-- 라임(LAIM) D1 스키마 v3
-- 비공개 관리자 콘솔용 설정 · 신고함 · 관리자 플래그 (기존 데이터는 건드리지 않는 추가 전용)
--
-- ※ users.is_admin 의 ALTER TABLE 은 이 파일에서 한 번만 실행해야 한다.
--    적용 전 `PRAGMA table_info(users);` 로 is_admin 컬럼이 없는지 확인하고 실행할 것.

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 기본 스킨: 블랙 + 라임
INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES ('theme_skin', 'black-lime', 0);

ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL DEFAULT 'etc',   -- user · job · chat · community · etc
  target_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL,                        -- 임금체불 · 노쇼 · 비매너 · 허위공고 · 기타
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '접수' CHECK (status IN ('접수', '검토중', '처리완료', '기각')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports(reporter_id, created_at DESC);
