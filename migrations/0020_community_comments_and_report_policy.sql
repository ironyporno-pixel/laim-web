-- 2026-12-28 — 커뮤니티 댓글 · 신고 처리 정책(처리완료 숨김/기각 복구) · 커뮤니티 글 추가 필드
-- (같은 내용을 functions/_lib/schema.ts 의 ensurePlatformSchema 가 지연 보강한다 — 이 파일은 수동 적용용)

-- 커뮤니티 글: 공정 · 중고장터 분류 · 가격 · 신고 처리완료 숨김
ALTER TABLE community_posts ADD COLUMN process TEXT;
ALTER TABLE community_posts ADD COLUMN market_category TEXT;
ALTER TABLE community_posts ADD COLUMN price INTEGER;
ALTER TABLE community_posts ADD COLUMN hidden_at INTEGER;
ALTER TABLE community_posts ADD COLUMN hidden_report_id TEXT;

-- 구직글: 신고 처리완료 숨김
ALTER TABLE seeker_posts ADD COLUMN hidden_at INTEGER;
ALTER TABLE seeker_posts ADD COLUMN hidden_report_id TEXT;

-- 커뮤니티 댓글
CREATE TABLE IF NOT EXISTS community_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  hidden_at INTEGER,
  hidden_report_id TEXT,
  FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE,
  FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_community_comments_post ON community_comments(post_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_community_comments_author ON community_comments(author_id, created_at DESC);
