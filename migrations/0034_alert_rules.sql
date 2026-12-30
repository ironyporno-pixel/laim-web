-- 2026-12-30 키워드·공정 알림 기준을 서버에 저장 — alert_rules
--  · 앱이 꺼져 있어도 새 구인글·커뮤니티 글이 올라오면 서버가 기준과 맞춰 알림함(notices) + 푸시를 보낸다.
--  · functions/_lib/schema.ts ensurePlatformSchema 의 DDL 도 같은 테이블을 지연 생성한다.
CREATE TABLE IF NOT EXISTS alert_rules (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'jobs' CHECK (scope IN ('jobs', 'community')),
  keyword TEXT NOT NULL DEFAULT '',
  process TEXT NOT NULL DEFAULT '전체',
  radius_km INTEGER NOT NULL DEFAULT 0,
  within_days INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_alert_rules_user ON alert_rules(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_alert_rules_scope ON alert_rules(scope, enabled);
