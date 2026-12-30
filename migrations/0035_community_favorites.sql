-- 2026-12-30 커뮤니티 글 찜(북마크) 서버 저장 — 글마다 사람별 찜 한 번
--  · 좋아요(community_likes)와 별개 — 좋아요 수에는 영향 없음
--  · 내 활동 → 찜 목록에 찜한 커뮤니티 글이 보인다 (sync 의 communityFavorites)
--  · functions/_lib/schema.ts ensurePlatformSchema 의 DDL 도 같은 테이블을 지연 생성한다.
CREATE TABLE IF NOT EXISTS community_favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_community_favorites_user ON community_favorites(user_id, created_at DESC);
