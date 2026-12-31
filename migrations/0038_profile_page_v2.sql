-- 2026-12-31 개인 프로필 페이지 v2 (시안 3종 반영) — 모두 멱등(IF NOT EXISTS)
--  · user_profile_meta     : 회원당 한 행 — 커버 사진 · 한 줄 소개 · 시공 분야(JSON 배열) · 셀프 공사 기록(JSON)
--  · user_portfolio_items  : 포트폴리오(작업자·업체 시공 사례 / 셀프 결과 사진) 항목 — 소프트 삭제(deleted_at)
--  · 기존 users 컬럼은 건드리지 않는다 — 기존 회원·seed- 데이터와 그대로 호환된다.
--  · functions/_lib/schema.ts ensurePlatformSchema 의 DDL 도 같은 테이블을 지연 생성한다(마이그레이션 전 DB 도 동작).
CREATE TABLE IF NOT EXISTS user_profile_meta (
  user_id TEXT PRIMARY KEY,
  cover_url TEXT,
  headline TEXT NOT NULL DEFAULT '',
  specialties_json TEXT NOT NULL DEFAULT '[]',
  self_project_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_portfolio_items (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  image_url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_user_portfolio_items_user
  ON user_portfolio_items(user_id, deleted_at, sort_order, created_at DESC);
