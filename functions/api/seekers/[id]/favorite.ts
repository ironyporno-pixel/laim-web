import { requireUser } from '../../../_lib/auth';
import { json, notFound } from '../../../_lib/http';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

/** POST /api/seekers/:id/favorite — 구직글 찜 토글 (사람마다 한 번) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const post = await env.DB.prepare('SELECT id FROM seeker_posts WHERE id = ? AND hidden_at IS NULL')
    .bind(params.id)
    .first<{ id: string }>();
  if (!post) throw notFound('구직글을 찾을 수 없어요.');

  const existing = await env.DB.prepare('SELECT 1 AS x FROM seeker_favorites WHERE user_id = ? AND seeker_id = ?')
    .bind(user.id, post.id)
    .first();
  if (existing) {
    await env.DB.prepare('DELETE FROM seeker_favorites WHERE user_id = ? AND seeker_id = ?').bind(user.id, post.id).run();
    return json({ ok: true, favorite: false });
  }
  await env.DB.prepare('INSERT INTO seeker_favorites (user_id, seeker_id, created_at) VALUES (?, ?, ?)')
    .bind(user.id, post.id, Date.now())
    .run();
  return json({ ok: true, favorite: true });
};
