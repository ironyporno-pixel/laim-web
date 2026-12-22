import { requireUser } from '../../_lib/auth';
import { json, notFound } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** POST /api/favorites/:jobId — 찜 토글 */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const job = await env.DB.prepare('SELECT id FROM jobs WHERE id = ?').bind(params.jobId).first<{ id: string }>();
  if (!job) throw notFound('공고를 찾을 수 없어요.');

  const existing = await env.DB.prepare('SELECT 1 AS x FROM favorites WHERE user_id = ? AND job_id = ?')
    .bind(user.id, params.jobId)
    .first();
  if (existing) {
    await env.DB.prepare('DELETE FROM favorites WHERE user_id = ? AND job_id = ?').bind(user.id, params.jobId).run();
    return json({ ok: true, favorite: false });
  }
  await env.DB.prepare('INSERT INTO favorites (user_id, job_id, created_at) VALUES (?, ?, ?)')
    .bind(user.id, params.jobId, Date.now())
    .run();
  return json({ ok: true, favorite: true });
};
