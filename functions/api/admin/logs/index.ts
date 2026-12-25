import { ensurePlatformSchema, requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';

interface LogRow {
  id: number;
  admin_id: string;
  admin_name: string;
  action: string;
  target_type: string;
  target_id: string;
  detail: string;
  created_at: number;
}

/** GET /api/admin/logs — 관리자 작업 로그 최근 100건 (관리자 전용) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '100') || 100, 1), 300);

  const { results } = await env.DB.prepare(
    'SELECT id, admin_id, admin_name, action, target_type, target_id, detail, created_at FROM admin_logs ORDER BY created_at DESC, id DESC LIMIT ?',
  )
    .bind(limit)
    .all<LogRow>();

  const logs = (results ?? []).map((l) => ({
    id: l.id,
    adminId: l.admin_id,
    adminName: l.admin_name,
    action: l.action,
    targetType: l.target_type,
    targetId: l.target_id,
    detail: l.detail,
    createdAt: l.created_at,
  }));

  return json({ ok: true, logs, count: logs.length });
};
