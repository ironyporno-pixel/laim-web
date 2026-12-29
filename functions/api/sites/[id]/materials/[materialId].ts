/**
 * /api/sites/:id/materials/:materialId — 자재 발주 편집 · 입고확인 · 삭제 (현장 노트 3단계 · 2026-12-29)
 *
 *  PATCH JSON { name?, unit_price?, qty?, arrival_date?, process_code?, status?, vendor?, memo? }
 *        · 관리자(owner): 전체 편집 — 금액은 단가 × 수량으로 다시 계산
 *        · 작업자(worker): name · arrival_date · process_code · status 만 (단가·금액·거래처·메모를 보내면 403)
 *        · 발주자(client): 403
 *        → { ok, material }  (작업자 응답에는 단가·금액·거래처·메모가 없다)
 *
 *  DELETE → { ok, deleted: id }  · 관리자(owner)만
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, forbidden, json, notFound, readJson, vStr } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  MATERIAL_MEMO_MAX,
  MATERIAL_NAME_MAX,
  MATERIAL_STATUSES,
  MATERIAL_VENDOR_MAX,
  ensureSitesSchema,
  normalizeProcessCode,
  requireSiteMember,
  requireSiteRole,
  validateSiteDate,
  type MaterialStatus,
} from '../../../../_lib/sites';
import {
  getSiteMaterial,
  materialAmount,
  materialFullView,
  materialWorkerView,
  validateMaterialPrice,
  validateMaterialQty,
  type SiteMaterialRow,
} from '../../../../_lib/site-money';

const PRICE_FIELDS = ['unit_price', 'qty', 'amount', 'vendor', 'memo'] as const;

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  if (role === 'client') throw forbidden('발주자는 자재 발주를 바꿀 수 없어요.');

  const row = await getSiteMaterial(db, site.id, String(params.materialId ?? ''));
  if (!row) throw notFound('자재를 찾을 수 없어요.');

  const body = await readJson(request);
  if (role === 'worker' && PRICE_FIELDS.some((k) => body[k] !== undefined)) {
    throw forbidden('단가 · 금액 · 거래처는 현장 관리자만 다룰 수 있어요.');
  }

  const sets: string[] = [];
  const bind: unknown[] = [];
  const next: SiteMaterialRow = { ...row };

  if (body.name !== undefined) {
    const name = vStr(body.name, '자재 이름', { min: 1, max: MATERIAL_NAME_MAX });
    next.name = name;
    sets.push('name = ?');
    bind.push(name);
  }
  if (body.arrival_date !== undefined) {
    const arrivalDate = validateSiteDate(body.arrival_date, '도착일');
    next.arrival_date = arrivalDate;
    sets.push('arrival_date = ?');
    bind.push(arrivalDate);
  }
  if (body.process_code !== undefined) {
    const code = normalizeProcessCode(body.process_code);
    next.process_code = code;
    sets.push('process_code = ?');
    bind.push(code);
  }
  if (body.status !== undefined) {
    const s = String(body.status).trim().toLowerCase();
    if (!(MATERIAL_STATUSES as readonly string[]).includes(s)) {
      throw badRequest('자재 상태는 ordered(발주중) · received(입고완료) 중 하나여야 해요.', { 상태: 'enum' });
    }
    next.status = s as MaterialStatus;
    sets.push('status = ?');
    bind.push(next.status);
  }
  if (body.unit_price !== undefined) {
    next.unit_price = validateMaterialPrice(body.unit_price);
    sets.push('unit_price = ?');
    bind.push(next.unit_price);
  }
  if (body.qty !== undefined) {
    next.qty = validateMaterialQty(body.qty);
    sets.push('qty = ?');
    bind.push(next.qty);
  }
  if (body.unit_price !== undefined || body.qty !== undefined) {
    next.amount = materialAmount(next.unit_price, next.qty);
    sets.push('amount = ?');
    bind.push(next.amount);
  }
  if (body.vendor !== undefined) {
    const vendor = vStr(body.vendor, '거래처', { min: 0, max: MATERIAL_VENDOR_MAX, optional: true });
    next.vendor = vendor;
    sets.push('vendor = ?');
    bind.push(vendor);
  }
  if (body.memo !== undefined) {
    const memo = vStr(body.memo, '메모', { min: 0, max: MATERIAL_MEMO_MAX, optional: true });
    next.memo = memo;
    sets.push('memo = ?');
    bind.push(memo);
  }

  if (sets.length === 0) throw badRequest('바꿀 내용이 없어요.');

  const now = Date.now();
  sets.push('updated_at = ?');
  bind.push(now);
  await db
    .prepare(`UPDATE site_materials SET ${sets.join(', ')} WHERE id = ? AND site_id = ?`)
    .bind(...bind, row.id, site.id)
    .run();
  await db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id).run();

  const updated: SiteMaterialRow = { ...next, updated_at: now };
  return json({ ok: true, material: role === 'owner' ? materialFullView(updated) : materialWorkerView(updated) });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  requireSiteRole(role, ['owner'], '현장 관리자만 자재 발주를 삭제할 수 있어요.');

  const materialId = String(params.materialId ?? '');
  const row = await getSiteMaterial(db, site.id, materialId);
  if (!row) throw notFound('자재를 찾을 수 없어요.');

  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM site_materials WHERE id = ? AND site_id = ?').bind(materialId, site.id),
    db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id),
  ]);
  return json({ ok: true, deleted: materialId });
};
