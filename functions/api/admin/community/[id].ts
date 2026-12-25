import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { json, notFound } from '../../../_lib/http';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

interface PostLite {
  id: string;
  author_id: string;
  title: string;
  deleted_at: number | null;
  author_name: string | null;
}

/** DELETE /api/admin/community/:id — 커뮤니티 글 관리자 삭제 (소프트 삭제) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT p.id, p.author_id, p.title, p.deleted_at, u.name AS author_name
       FROM community_posts p LEFT JOIN users u ON u.id = p.author_id
      WHERE p.id = ?`,
  )
    .bind(params.id)
    .first<PostLite>();
  if (!row) throw notFound('커뮤니티 글을 찾을 수 없어요.');

  if (row.deleted_at) return json({ ok: true, deleted: row.id, alreadyDeleted: true });

  await env.DB.prepare('UPDATE community_posts SET deleted_at = ? WHERE id = ?').bind(Date.now(), row.id).run();
  await logAdminAction(env.DB, admin, {
    action: 'community.delete',
    targetType: 'community',
    targetId: row.id,
    detail: `${row.title} · ${row.author_name ?? '(탈퇴 회원)'}`,
  });
  return json({ ok: true, deleted: row.id });
};
