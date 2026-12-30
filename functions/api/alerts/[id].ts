import { requireUser } from '../../_lib/auth';
import { json, notFound, readJson, vBool } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

interface AlertRuleRow {
  id: string;
  user_id: string;
  scope: string;
  keyword: string;
  process: string;
  radius_km: number;
  within_days: number;
  enabled: number;
  created_at: number;
}

function toDto(r: AlertRuleRow) {
  return {
    id: r.id,
    scope: r.scope === 'community' ? 'community' : 'jobs',
    keyword: r.keyword,
    process: r.process || '전체',
    radiusKm: r.radius_km,
    withinDays: r.within_days,
    enabled: !!r.enabled,
    createdAt: r.created_at,
  };
}

/** PATCH /api/alerts/:id — 알림 기준 켜기/끄기 (body: { enabled }) */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM alert_rules WHERE id = ? AND user_id = ?')
    .bind(params.id, user.id)
    .first<AlertRuleRow>();
  if (!row) throw notFound('알림 기준을 찾을 수 없어요.');
  const body = await readJson(request);
  const enabled = vBool(body.enabled) ? 1 : 0;
  await env.DB.prepare('UPDATE alert_rules SET enabled = ? WHERE id = ?').bind(enabled, row.id).run();
  return json({ ok: true, alert: toDto({ ...row, enabled }) });
};

/** DELETE /api/alerts/:id — 알림 기준 삭제 */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT id FROM alert_rules WHERE id = ? AND user_id = ?')
    .bind(params.id, user.id)
    .first<{ id: string }>();
  if (!row) throw notFound('알림 기준을 찾을 수 없어요.');
  await env.DB.prepare('DELETE FROM alert_rules WHERE id = ?').bind(row.id).run();
  return json({ ok: true, deleted: row.id });
};
