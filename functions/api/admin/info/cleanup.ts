import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { json, readJson } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * POST /api/admin/info/cleanup — 오래된 현장 정보 정리 (관리자 전용)
 *   본문: { days?: 30, includePinned?: false }
 *   등록한 지 days 일이 지난 항목을 지운다. 고정(pinned) 항목은 includePinned = true 가 아니면 남긴다.
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const rawDays = body.days === undefined || body.days === null || body.days === '' ? 30 : Number(body.days);
  const days = Math.min(Math.max(Number.isFinite(rawDays) ? Math.floor(rawDays) : 30, 1), 365);
  const includePinned = body.includePinned === true || body.includePinned === 'true' || body.includePinned === 1;
  const cutoff = Date.now() - days * DAY_MS;

  const res = includePinned
    ? await env.DB.prepare('DELETE FROM info_items WHERE created_at < ?').bind(cutoff).run()
    : await env.DB.prepare('DELETE FROM info_items WHERE created_at < ? AND pinned = 0').bind(cutoff).run();
  const deleted = Number(res?.meta?.changes ?? 0);

  await logAdminAction(env.DB, admin, {
    action: 'info.cleanup',
    targetType: 'info_item',
    targetId: '',
    detail: `${days}일 지난 정보 ${deleted}건 삭제${includePinned ? ' (고정 포함)' : ' (고정 유지)'}`,
  });

  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM info_items').first<{ n: number }>();
  return json({ ok: true, days, includePinned, deleted, remaining: Number(left?.n ?? 0) });
};
