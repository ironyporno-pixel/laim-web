import { ensureAdminSchema, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import { purgeDueWithdrawals, toWithdrawalDto, type WithdrawalRow } from '../../../_lib/withdraw';
import type { PagesContext } from '../../../_lib/types';

const STATUSES = ['pending', 'restored', 'purged'] as const;

/**
 * GET /api/admin/withdrawals — 탈퇴 회원 관리 (관리자 전용)
 *  · ?q= 이름 · 전화 · 사유 검색 (마스킹 값도 검색된다)
 *  · ?status=pending|restored|purged (없으면 전체)
 *  · 유예가 끝난 건은 이 요청에서 먼저 파기(purgeDueWithdrawals)해 상태를 최신으로 맞춘다.
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureAdminSchema(env.DB);
  const now = Date.now();
  await purgeDueWithdrawals(env.DB, now);

  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const statusParam = (url.searchParams.get('status') ?? '').trim();
  const status = (STATUSES as readonly string[]).includes(statusParam) ? statusParam : '';
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '300') || 300, 1), 500);

  const where: string[] = [];
  const bind: unknown[] = [];
  if (q) {
    where.push('(name LIKE ? OR phone LIKE ? OR name_masked LIKE ? OR phone_masked LIKE ? OR reason LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like, like, like);
  }
  if (status) {
    where.push('status = ?');
    bind.push(status);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT * FROM member_withdrawals ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY requested_at DESC LIMIT ?`,
  )
    .bind(...bind)
    .all<WithdrawalRow>();

  const items = (results ?? []).map((wd) => toWithdrawalDto(wd, now));

  // 상태별 · 사유별 통계 (검색 조건과 무관한 전체 기준)
  const statusRows = await env.DB.prepare('SELECT status, COUNT(*) AS n FROM member_withdrawals GROUP BY status')
    .all<{ status: string; n: number }>();
  const counts: Record<string, number> = { pending: 0, restored: 0, purged: 0 };
  for (const r of statusRows.results ?? []) counts[r.status] = Number(r.n ?? 0);
  const reasonRows = await env.DB.prepare(
    `SELECT CASE WHEN TRIM(COALESCE(reason, '')) = '' THEN '' ELSE TRIM(reason) END AS reason, COUNT(*) AS n
     FROM member_withdrawals GROUP BY 1 ORDER BY n DESC LIMIT 30`,
  ).all<{ reason: string; n: number }>();
  const byReason = (reasonRows.results ?? []).map((r) => ({ reason: r.reason ?? '', count: Number(r.n ?? 0) }));

  return json({
    ok: true,
    now,
    items,
    stats: {
      total: counts.pending + counts.restored + counts.purged,
      pending: counts.pending,
      restored: counts.restored,
      purged: counts.purged,
      byReason,
    },
  });
};
