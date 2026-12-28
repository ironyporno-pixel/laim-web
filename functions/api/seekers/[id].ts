import { optionalUser, requireUser } from '../../_lib/auth';
import { forbidden, json, notFound } from '../../_lib/http';
import { loadSeekerById } from '../../_lib/repo';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext, SeekerPostRow } from '../../_lib/types';

/** GET /api/seekers/:id — 구직글 상세 (숨김 글 · 내가 신고한 글은 404) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const seekerPost = await loadSeekerById(env.DB, params.id, viewer?.id ?? null);
  if (!seekerPost) throw notFound('구직글을 찾을 수 없어요.');

  if (viewer) {
    const reported = await env.DB.prepare(
      `SELECT id FROM reports
        WHERE reporter_id = ? AND target_type = 'seeker' AND target_id = ? AND status != '기각'
        LIMIT 1`,
    )
      .bind(viewer.id, seekerPost.id)
      .first<{ id: string }>();
    if (reported) throw notFound('구직글을 찾을 수 없어요.');
  }

  return json({ ok: true, seekerPost });
};

/** DELETE /api/seekers/:id — 내 구직글 삭제 */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM seeker_posts WHERE id = ?').bind(params.id).first<SeekerPostRow>();
  if (!row) throw notFound('구직글을 찾을 수 없어요.');
  if (row.user_id !== user.id) throw forbidden('내 구직글만 삭제할 수 있어요.');
  await env.DB.prepare('DELETE FROM seeker_posts WHERE id = ?').bind(row.id).run();
  return json({ ok: true });
};
