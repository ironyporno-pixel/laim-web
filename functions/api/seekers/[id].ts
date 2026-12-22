import { requireUser } from '../../_lib/auth';
import { forbidden, json, notFound } from '../../_lib/http';
import type { PagesContext, SeekerPostRow } from '../../_lib/types';

/** DELETE /api/seekers/:id — 내 구직글 삭제 */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const row = await env.DB.prepare('SELECT * FROM seeker_posts WHERE id = ?').bind(params.id).first<SeekerPostRow>();
  if (!row) throw notFound('구직글을 찾을 수 없어요.');
  if (row.user_id !== user.id) throw forbidden('내 구직글만 삭제할 수 있어요.');
  await env.DB.prepare('DELETE FROM seeker_posts WHERE id = ?').bind(row.id).run();
  return json({ ok: true });
};
