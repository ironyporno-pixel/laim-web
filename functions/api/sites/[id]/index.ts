/**
 * /api/sites/:id — 현장 하나 읽기 / 편집 / 삭제 (현장 노트 1단계 · 2026-12-29)
 *
 *  GET    /api/sites/:id (현장 사람 누구나 · 로그인 필요)
 *         → { ok, site: { ...요약, can_see_money, members: [...], splats: [...] } }
 *         · 돈 정보는 role 이 owner(관리자)일 때만 can_see_money:true — 작업자·발주자에게는 내려주지 않는다
 *         · splats: 이 현장에 붙인 3D 스캔 목록 (붙인 시각 최신순) — 탭하면 앱의 3D 뷰어로 연다
 *         · 현장 사람이 아니면 404 (다른 사람 현장의 존재 여부를 알려 주지 않는다)
 *
 *  PATCH  /api/sites/:id   JSON { title?, address?, area_pyeong?, status?, start_date?, end_date? }
 *         → { ok, site: 상세 }   · 관리자(owner)만
 *
 *  DELETE /api/sites/:id   → { ok, deleted: id }   · 관리자(owner)만 — 붙인 3D 스캔 링크 · 사람 목록도 함께 지운다
 *         (3D 스캔 결과(splat_jobs · splat_results) 자체는 지우지 않는다 — 현장과의 연결만 끊는다)
 */
import { requireUser } from '../../../_lib/auth';
import { badRequest, json, readJson, vEnum, vStr } from '../../../_lib/http';
import type { PagesContext } from '../../../_lib/types';
import {
  SITE_STATUSES,
  checkSitePeriod,
  ensureSitesSchema,
  listSiteDetails,
  normalizeAreaPyeong,
  normalizeQuoteAmount,
  requireSiteMember,
  requireSiteRole,
  validateSiteDate,
  type SiteRow,
  type SiteStatus,
} from '../../../_lib/sites';

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  const detail = await listSiteDetails(db, site, role);
  return json({ ok: true, site: detail });
};

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 현장 정보를 수정할 수 있어요.');

  const body = await readJson(request);
  const sets: string[] = [];
  const bind: unknown[] = [];
  const next: SiteRow = { ...site };

  if (body.title !== undefined) {
    const title = vStr(body.title, '현장 이름', { min: 1, max: 60 });
    sets.push('title = ?');
    bind.push(title);
    next.title = title;
  }
  if (body.address !== undefined) {
    const address = vStr(body.address, '주소', { min: 0, max: 120, optional: true });
    sets.push('address = ?');
    bind.push(address);
    next.address = address;
  }
  if (body.area_pyeong !== undefined) {
    const area = normalizeAreaPyeong(body.area_pyeong);
    sets.push('area_pyeong = ?');
    bind.push(area);
    next.area_pyeong = area;
  }
  if (body.status !== undefined) {
    const status: SiteStatus = vEnum(body.status, '상태', SITE_STATUSES);
    sets.push('status = ?');
    bind.push(status);
    next.status = status;
  }
  if (body.start_date !== undefined) {
    const startDate = validateSiteDate(body.start_date, '시작일');
    sets.push('start_date = ?');
    bind.push(startDate);
    next.start_date = startDate;
  }
  if (body.end_date !== undefined) {
    const endDate = validateSiteDate(body.end_date, '종료일');
    sets.push('end_date = ?');
    bind.push(endDate);
    next.end_date = endDate;
  }
  if (body.quote_amount !== undefined) {
    // 견적 금액 (정수 원 · null/빈 값이면 지움) — 관리자만 바꿀 수 있다 (위에서 owner 확인)
    const quoteAmount = normalizeQuoteAmount(body.quote_amount);
    sets.push('quote_amount = ?');
    bind.push(quoteAmount);
    next.quote_amount = quoteAmount;
  }

  if (sets.length === 0) throw badRequest('바꿀 내용이 없어요.');
  checkSitePeriod(next.start_date ?? '', next.end_date ?? '');

  const now = Date.now();
  sets.push('updated_at = ?');
  bind.push(now);
  await db
    .prepare(`UPDATE sites SET ${sets.join(', ')} WHERE id = ?`)
    .bind(...bind, site.id)
    .run();

  const updated: SiteRow = { ...next, updated_at: now };
  const detail = await listSiteDetails(db, updated, role);
  return json({ ok: true, site: detail });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 현장을 삭제할 수 있어요.');

  await db.batch([
    db.prepare('DELETE FROM site_schedules WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM site_materials WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM site_ledger WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM site_invites WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM site_splats WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM site_members WHERE site_id = ?').bind(site.id),
    db.prepare('DELETE FROM sites WHERE id = ?').bind(site.id),
  ]);
  return json({ ok: true, deleted: site.id });
};
