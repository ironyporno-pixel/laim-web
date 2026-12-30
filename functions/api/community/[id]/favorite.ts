import { requireUser } from '../../../_lib/auth';
import { json, notFound } from '../../../_lib/http';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

/**
 * POST /api/community/:id/favorite — 커뮤니티 글 찜(북마크) 누르기 / 다시 누르면 취소 (사람마다 한 번)
 *  · 좋아요(/like)와 별개 — 좋아요 수에는 영향 없음
 *  · 응답: { ok, favorited } — 내 활동 → 찜 목록은 sync 의 communityFavorites 를 쓴다
 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const postId = params.id;
  const post = await env.DB.prepare(
    'SELECT id, author_id FROM community_posts WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL',
  )
    .bind(postId)
    .first<{ id: string; author_id: string }>();
  if (!post) throw notFound('커뮤니티 글을 찾을 수 없어요.');

  const now = Date.now();
  const existing = await env.DB.prepare('SELECT 1 AS x FROM community_favorites WHERE user_id = ? AND post_id = ?')
    .bind(user.id, postId)
    .first<{ x: number }>();
  let favorited: boolean;
  if (existing) {
    await env.DB.prepare('DELETE FROM community_favorites WHERE user_id = ? AND post_id = ?').bind(user.id, postId).run();
    favorited = false;
  } else {
    await env.DB.prepare('INSERT OR IGNORE INTO community_favorites (user_id, post_id, created_at) VALUES (?, ?, ?)')
      .bind(user.id, postId, now)
      .run();
    favorited = true;
  }
  return json({ ok: true, favorited });
};
