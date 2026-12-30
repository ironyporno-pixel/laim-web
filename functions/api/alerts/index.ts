import { requireUser } from '../../_lib/auth';
import { PROCESSES } from '../../_lib/domain';
import { badRequest, json, readJson, vBool, vEnum, vInt, vStr } from '../../_lib/http';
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

/** GET /api/alerts — 내 키워드·공정 알림 기준 목록 (최신 순) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { results } = await env.DB.prepare('SELECT * FROM alert_rules WHERE user_id = ? ORDER BY created_at DESC')
    .bind(user.id)
    .all<AlertRuleRow>();
  return json({ ok: true, alerts: (results ?? []).map(toDto) });
};

/** POST /api/alerts — 알림 기준 저장 (body: { scope, keyword?, process?, radiusKm?, withinDays?, enabled? }) */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const scope = vEnum(body.scope ?? 'jobs', '알림 대상', ['jobs', 'community'] as const);
  const keyword = vStr(body.keyword ?? '', '키워드', { min: 0, max: 20, optional: true }).trim();
  const process = body.process === undefined || body.process === null || body.process === '' ? '전체' : vStr(body.process, '공정', { min: 1, max: 10 });
  if (process !== '전체' && !(PROCESSES as readonly string[]).includes(process)) {
    throw badRequest('공정은 전체 또는 목록에 있는 공정 중에서 골라 주세요.');
  }
  let radiusKm = 0;
  if (scope === 'jobs' && body.radiusKm !== undefined && body.radiusKm !== null && body.radiusKm !== '') {
    radiusKm = vInt(body.radiusKm, '반경', { min: 0, max: 300 });
  }
  let withinDays = 0;
  if (scope === 'jobs' && body.withinDays !== undefined && body.withinDays !== null && body.withinDays !== '') {
    withinDays = vInt(body.withinDays, '시작일', { min: 0, max: 30 });
  }
  if (!keyword && process === '전체') throw badRequest('키워드나 공정 중 하나는 정해 주세요.');
  const enabled = body.enabled === undefined ? true : vBool(body.enabled) ? 1 : 0;

  const now = Date.now();
  const id = `alert_${crypto.randomUUID()}`;
  await env.DB.prepare(
    `INSERT INTO alert_rules (id, user_id, scope, keyword, process, radius_km, within_days, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, user.id, scope, keyword, process, radiusKm, withinDays, enabled, now)
    .run();

  const row = await env.DB.prepare('SELECT * FROM alert_rules WHERE id = ?').bind(id).first<AlertRuleRow>();
  return json({ ok: true, alert: toDto(row as AlertRuleRow) }, 201);
};
