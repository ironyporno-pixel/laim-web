import { requireUser } from '../../../_lib/auth';
import { json, notFound } from '../../../_lib/http';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

/**
 * POST /api/community/:id/like — 좋아요 누르기 / 다시 누르면 취소 (사람마다 한 번)
 *  · 응답: { ok, liked, likes } — 좋아요 수는 community_likes 행 수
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
  const existing = await env.DB.prepare('SELECT 1 AS x FROM community_likes WHERE post_id = ? AND user_id = ?')
    .bind(postId, user.id)
    .first<{ x: number }>();
  let liked: boolean;
  if (existing) {
    await env.DB.prepare('DELETE FROM community_likes WHERE post_id = ? AND user_id = ?').bind(postId, user.id).run();
    liked = false;
  } else {
    await env.DB.prepare('INSERT OR IGNORE INTO community_likes (post_id, user_id, created_at) VALUES (?, ?, ?)')
      .bind(postId, user.id, now)
      .run();
    liked = true;
  }
  const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM community_likes WHERE post_id = ?')
    .bind(postId)
    .first<{ n: number }>();
  const likes = Number(countRow?.n ?? 0);
  // 운영 콘솔 목록(p.likes)도 같은 수로 맞춰 둔다
  await env.DB.prepare('UPDATE community_posts SET likes = ? WHERE id = ?').bind(likes, postId).run();
  return json({ ok: true, liked, likes });
};
