-- 라임(LAIM) 커뮤니티 새 글·댓글(seedc-%)만 걷어내기 (2026-12-31)
--
-- 지우는 것  : 새로 깐 커뮤니티 글 70건(seedc-post-%) · 댓글 268건(seedc-cmt-%) · 좋아요 665건(community_likes)
--              + seedc-% 글·댓글에 달린 신고(reports) · 찜(community_favorites)
-- 안 지우는 것: 기존 커뮤니티 글 30건(seed-post-%)·댓글 76건(seed-cmt-%) · 회원 100명(seed-%) · 공고 · 구직글 · 실제 사용자 글/댓글/좋아요
--
-- 실행: npx wrangler d1 execute laim-db --remote --file=scripts/clear-seed-community.sql
-- 멱등: 여러 번 실행해도 안전. seedc-% 가 이미 0건이면 아무것도 지워지지 않는다.
PRAGMA defer_foreign_keys = TRUE;

-- 1) seedc-% 글에 달린 좋아요 · 찜 · 신고
DELETE FROM community_likes WHERE post_id LIKE 'seedc-%';
DELETE FROM community_favorites WHERE post_id LIKE 'seedc-%';
DELETE FROM reports WHERE (target_type = 'community' AND target_id LIKE 'seedc-%') OR (target_type = 'comment' AND target_id LIKE 'seedc-%');

-- 2) seedc-% 댓글 (seedc-% 글에 달린 댓글이면 id 가 달라도 함께)
DELETE FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%';

-- 3) seedc-% 글
DELETE FROM community_posts WHERE id LIKE 'seedc-%';

-- 확인 (모두 0 이어야 함):
--   SELECT COUNT(*) FROM community_posts    WHERE id LIKE 'seedc-%';
--   SELECT COUNT(*) FROM community_comments WHERE id LIKE 'seedc-%' OR post_id LIKE 'seedc-%';
--   SELECT COUNT(*) FROM community_likes    WHERE post_id LIKE 'seedc-%';
-- 그대로 남아 있어야 함:
--   SELECT COUNT(*) FROM users              WHERE id LIKE 'seed-%';        → 100
--   SELECT COUNT(*) FROM community_posts    WHERE id GLOB 'seed-post-*';  → 기존 30
--   SELECT COUNT(*) FROM community_comments WHERE id GLOB 'seed-cmt-*';   → 기존 76
