import { ensurePlatformSchema, maskPhone, requireAdmin } from '../../../_lib/admin';
import { parseJsonArray } from '../../../_lib/domain';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface CommunityAdminRow {
  id: string;
  author_id: string;
  cat: string;
  title: string;
  body: string;
  images_json: string;
  likes: number;
  created_at: number;
  deleted_at: number | null;
  author_name: string | null;
  author_phone: string | null;
  author_dong: string | null;
  author_role: string | null;
}

/** GET /api/admin/community — 커뮤니티 글 관리 목록 (관리자 전용, 삭제된 글 포함) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '200') || 200, 1), 500);

  const where: string[] = [];
  const bind: unknown[] = [];
  if (q) {
    where.push('(p.title LIKE ? OR p.body LIKE ? OR u.name LIKE ? OR u.dong LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT p.id, p.author_id, p.cat, p.title, p.body, p.images_json, p.likes, p.created_at, p.deleted_at,
            u.name AS author_name, u.phone AS author_phone, u.dong AS author_dong, u.role AS author_role
       FROM community_posts p LEFT JOIN users u ON u.id = p.author_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.created_at DESC
      LIMIT ?`,
  )
    .bind(...bind)
    .all<CommunityAdminRow>();

  const posts = (results ?? []).map((p) => ({
    id: p.id,
    authorId: p.author_id,
    authorName: p.author_name ?? '(탈퇴 회원)',
    authorPhoneMasked: p.author_phone ? maskPhone(p.author_phone) : '',
    authorDong: p.author_dong ?? '',
    authorRole: p.author_role ?? '',
    cat: p.cat,
    title: p.title,
    body: p.body,
    images: parseJsonArray(p.images_json),
    likes: p.likes,
    deleted: !!p.deleted_at,
    deletedAt: p.deleted_at,
    createdAt: p.created_at,
  }));

  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM community_posts WHERE deleted_at IS NULL').first<{ n: number }>();
  return json({ ok: true, posts, total: Number(total?.n ?? posts.length) });
};
