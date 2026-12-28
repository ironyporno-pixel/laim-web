import { requireUser } from '../../../../_lib/auth';
import { forbidden, json, notFound } from '../../../../_lib/http';
import { ensurePlatformSchema } from '../../../../_lib/schema';
import type { PagesContext } from '../../../../_lib/types';

interface CommentLite {
  id: string;
  post_id: string;
  author_id: string;
  deleted_at: number | null;
}

/** DELETE /api/community/:id/comments/:commentId — 내 댓글 삭제 (소프트 삭제) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);

  const row = await env.DB.prepare(
    'SELECT id, post_id, author_id, deleted_at FROM community_comments WHERE id = ? AND post_id = ?',
  )
    .bind(params.commentId, params.id)
    .first<CommentLite>();
  if (!row || row.deleted_at) throw notFound('댓글을 찾을 수 없어요.');
  if (row.author_id !== user.id) throw forbidden('내가 쓴 댓글만 삭제할 수 있어요.');

  await env.DB.prepare('UPDATE community_comments SET deleted_at = ? WHERE id = ?').bind(Date.now(), row.id).run();
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM community_comments WHERE post_id = ? AND deleted_at IS NULL AND hidden_at IS NULL',
  )
    .bind(row.post_id)
    .first<{ n: number }>();
  return json({ ok: true, deleted: row.id, count: Number(countRow?.n ?? 0) });
};
