-- 2026-12-30 커뮤니티 좋아요 서버 저장 — 글마다 사람별 좋아요 한 번
--  · 좋아요 수는 community_likes 행 수로 센다 (community_posts.likes 는 운영 콘솔 표시용으로 함께 맞춘다)
--  · functions/_lib/schema.ts ensurePlatformSchema 의 DDL 도 같은 테이블을 지연 생성한다.
CREATE TABLE IF NOT EXISTS community_likes (
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_community_likes_user ON community_likes(user_id, created_at DESC);
