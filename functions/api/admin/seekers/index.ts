import { maskPhone, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface AdminSeekerRow {
  id: string;
  user_id: string;
  author_name: string | null;
  author_phone: string | null;
  author_dong: string | null;
  process: string;
  role: string;
  title: string;
  body: string;
  pay_type: string;
  pay_amount: number;
  available: string;
  created_at: number;
}

/** GET /api/admin/seekers — 구직글 관리 목록 (관리자 전용, 최신 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '200') || 200, 1), 500);

  const where: string[] = [];
  const bind: unknown[] = [];
  if (q) {
    where.push('(s.title LIKE ? OR s.body LIKE ? OR s.process LIKE ? OR s.role LIKE ? OR u.name LIKE ? OR u.dong LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like, like, like);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT s.id, s.user_id, u.name AS author_name, u.phone AS author_phone, u.dong AS author_dong,
            s.process, s.role, s.title, s.body, s.pay_type, s.pay_amount, s.available, s.created_at
       FROM seeker_posts s LEFT JOIN users u ON u.id = s.user_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY s.created_at DESC LIMIT ?`,
  )
    .bind(...bind)
    .all<AdminSeekerRow>();

  const seekers = (results ?? []).map((s) => ({
    id: s.id,
    userId: s.user_id,
    authorName: s.author_name ?? '(탈퇴 회원)',
    authorPhoneMasked: s.author_phone ? maskPhone(s.author_phone) : '',
    authorDong: s.author_dong ?? '',
    process: s.process,
    role: s.role,
    title: s.title,
    body: s.body,
    payType: s.pay_type,
    payAmount: s.pay_amount,
    available: s.available,
    createdAt: s.created_at,
  }));

  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM seeker_posts').first<{ n: number }>();
  return json({ ok: true, seekers, total: Number(total?.n ?? seekers.length) });
};
