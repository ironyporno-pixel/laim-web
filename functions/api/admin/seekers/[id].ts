import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { json, notFound } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface SeekerBriefRow {
  id: string;
  user_id: string;
  title: string;
  author_name: string | null;
}

/** DELETE /api/admin/seekers/:id — 구직글 삭제 (관리자 전용) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const row = await env.DB.prepare(
    `SELECT s.id, s.user_id, s.title, u.name AS author_name
       FROM seeker_posts s LEFT JOIN users u ON u.id = s.user_id
      WHERE s.id = ?`,
  )
    .bind(params.id)
    .first<SeekerBriefRow>();
  if (!row) throw notFound('구직글을 찾을 수 없어요.');

  await env.DB.prepare('DELETE FROM seeker_posts WHERE id = ?').bind(row.id).run();
  await logAdminAction(env.DB, admin, {
    action: 'seeker.delete',
    targetType: 'seeker',
    targetId: row.id,
    detail: `${row.title} · ${row.author_name ?? '(탈퇴 회원)'}`,
  });
  return json({ ok: true, deleted: row.id });
};
