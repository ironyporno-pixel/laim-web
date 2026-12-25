import { ensureAdminSchema, isAdminUser, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import type { PagesContext, UserRow } from '../../../_lib/types';

/** GET /api/admin/users — 회원 / 인증 관리 목록 (관리자 전용, 최신 가입 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '200') || 200, 1), 500);
  const now = Date.now();

  const where: string[] = [];
  const bind: unknown[] = [];
  if (q) {
    where.push('(name LIKE ? OR phone LIKE ? OR dong LIKE ? OR role LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT * FROM users ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`,
  )
    .bind(...bind)
    .all<UserRow>();

  const users = (results ?? []).map((u) => {
    const banned = isUserBanned(u, now);
    return {
      id: u.id,
      name: u.name,
      phoneMasked: maskPhone(u.phone),
      dong: u.dong,
      role: u.role,
      processes: u.processes,
      temp: u.temp,
      completedJobs: u.completed_jobs,
      verifiedPhone: !!u.verified_phone,
      verifiedBiz: !!u.verified_biz,
      isAdmin: isAdminUser(u, env),
      isAdminFlag: Number(u.is_admin) === 1,
      banned,
      bannedAt: banned ? (u.banned_at ?? null) : null,
      bannedUntil: banned ? (u.banned_until ?? null) : null,
      bannedReason: banned ? (u.banned_reason ?? '') : '',
      createdAt: u.created_at,
    };
  });

  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
  return json({ ok: true, users, total: Number(total?.n ?? users.length) });
};
