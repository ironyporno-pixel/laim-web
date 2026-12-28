import { optionalUser, requireUser } from '../../_lib/auth';
import { COMMUNITY_SELECT, toCommunityDto, type CommunityRow } from '../../_lib/community';
import { forbidden, json, notFound } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

interface PostLite {
  id: string;
  author_id: string;
  deleted_at: number | null;
  hidden_at?: number | null;
}

/** GET /api/community/:id — 커뮤니티 글 상세 (삭제·숨김·내가 신고한 글이면 404) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare(
    `${COMMUNITY_SELECT}
      WHERE p.id = ? AND p.deleted_at IS NULL AND p.hidden_at IS NULL`,
  )
    .bind(params.id)
    .first<CommunityRow>();
  if (!row) throw notFound('커뮤니티 글을 찾을 수 없어요.');

  if (viewer) {
    const reported = await env.DB.prepare(
      `SELECT id FROM reports
        WHERE reporter_id = ? AND target_type = 'community' AND target_id = ? AND status != '기각'
        LIMIT 1`,
    )
      .bind(viewer.id, row.id)
      .first<{ id: string }>();
    if (reported) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  }

  return json({ ok: true, post: toCommunityDto(row, viewer?.id ?? null) });
};

/** DELETE /api/community/:id — 내 커뮤니티 글 삭제 (소프트 삭제: deleted_at 기록) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT id, author_id, deleted_at FROM community_posts WHERE id = ?')
    .bind(params.id)
    .first<PostLite>();
  if (!row || row.deleted_at) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  if (row.author_id !== user.id) throw forbidden('내가 쓴 글만 삭제할 수 있어요.');

  await env.DB.prepare('UPDATE community_posts SET deleted_at = ? WHERE id = ?').bind(Date.now(), row.id).run();
  return json({ ok: true, deleted: row.id });
};
