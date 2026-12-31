import { ensureAdminSchema, isAdminUser, maskPhone, requireAdmin } from '../../../_lib/admin';
import { isUserBanned } from '../../../_lib/auth';
import { json } from '../../../_lib/http';
import type { PagesContext, UserRow } from '../../../_lib/types';

interface UserWithWithdrawRow extends UserRow {
  wd_id: string | null;
  wd_status: string | null;
  wd_reason: string | null;
  wd_requested_at: number | null;
  wd_purge_at: number | null;
  wd_name_masked: string | null;
  wd_phone_masked: string | null;
}

/** GET /api/admin/users — 회원 / 인증 관리 목록 (관리자 전용, 최신 가입 순)
 *  · 탈퇴 유예 중인 회원은 마스킹된 이름 · 전화와 함께 withdraw 정보(유예 만료일 · 사유)를 내려준다. */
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
    where.push('(u.name LIKE ? OR u.phone LIKE ? OR u.dong LIKE ? OR u.role LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT u.*,
            w.id AS wd_id, w.status AS wd_status, w.reason AS wd_reason, w.requested_at AS wd_requested_at,
            w.purge_at AS wd_purge_at, w.name_masked AS wd_name_masked, w.phone_masked AS wd_phone_masked
     FROM users u
     LEFT JOIN member_withdrawals w ON w.id = (
       SELECT w2.id FROM member_withdrawals w2
       WHERE w2.user_id = u.id AND w2.status = 'pending'
       ORDER BY w2.requested_at DESC LIMIT 1
     )
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY u.created_at DESC LIMIT ?`,
  )
    .bind(...bind)
    .all<UserWithWithdrawRow>();

  const users = (results ?? []).map((u) => {
    const banned = isUserBanned(u, now);
    const withdrawn = !!u.wd_id;
    return {
      id: u.id,
      name: withdrawn ? (u.wd_name_masked ?? '탈퇴회원') : u.name,
      phoneMasked: withdrawn ? (u.wd_phone_masked ?? '') : maskPhone(u.phone),
      dong: u.dong,
      role: u.role,
      processes: u.processes,
      temp: u.temp,
      completedJobs: u.completed_jobs,
      verifiedPhone: !!u.verified_phone,
      verifiedBiz: !!u.verified_biz,
      isAdmin: isAdminUser(u, env),
      isAdminFlag: Number(u.is_admin) === 1,
      banned: banned && !withdrawn,
      bannedAt: banned && !withdrawn ? (u.banned_at ?? null) : null,
      bannedUntil: banned && !withdrawn ? (u.banned_until ?? null) : null,
      bannedReason: banned && !withdrawn ? (u.banned_reason ?? '') : '',
      withdraw: withdrawn
        ? {
            id: u.wd_id,
            status: u.wd_status ?? 'pending',
            reason: u.wd_reason ?? '',
            requestedAt: u.wd_requested_at ?? null,
            purgeAt: u.wd_purge_at ?? null,
            daysLeft: u.wd_purge_at ? Math.max(0, Math.ceil((u.wd_purge_at - now) / 86_400_000)) : 0,
          }
        : null,
      withdrawStatus: u.withdraw_status ?? null,
      createdAt: u.created_at,
    };
  });

  const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE COALESCE(withdraw_status, '') = ''").first<{
    n: number;
  }>();
  return json({ ok: true, users, total: Number(total?.n ?? users.length) });
};
