/**
 * /api/sites/:id/materials — 자재 발주 목록 · 추가 (현장 노트 3단계 · 2026-12-29)
 *
 *  GET  → 관리자(owner): { ok, materials: [ 전체(단가·수량·금액·거래처·메모 포함) ], total }
 *         작업자(worker): { ok, materials: [ { id, site_id, name, arrival_date, process_code, status, created_at, updated_at } ] }
 *                         — 단가·금액·거래처·메모는 응답에서 아예 뺀다
 *         발주자(client): 403
 *
 *  POST JSON { name, unit_price?, qty?, arrival_date?, process_code?, status?, vendor?, memo? }
 *         · 관리자: 전체 입력 · 금액 = 단가 × 수량 (정수 원)
 *         · 작업자: name · arrival_date · process_code · status 만 (단가·금액·거래처 필드를 보내면 403)
 *         · 발주자: 403
 */
import { requireUser } from '../../../../_lib/auth';
import { badRequest, forbidden, json, readJson, vStr } from '../../../../_lib/http';
import type { PagesContext } from '../../../../_lib/types';
import {
  MATERIAL_MEMO_MAX,
  MATERIAL_NAME_MAX,
  MATERIAL_STATUSES,
  MATERIAL_VENDOR_MAX,
  ensureSitesSchema,
  normalizeProcessCode,
  requireSiteMember,
  validateSiteDate,
  type MaterialStatus,
} from '../../../../_lib/sites';
import {
  listSiteMaterials,
  materialAmount,
  materialFullView,
  materialWorkerView,
  materialsForRole,
  validateMaterialPrice,
  validateMaterialQty,
  type SiteMaterialRow,
} from '../../../../_lib/site-money';
import { randomHex } from '../../../../_lib/auth';

const PRICE_FIELDS = ['unit_price', 'qty', 'amount', 'vendor', 'memo'] as const;

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  if (role === 'client') throw forbidden('발주자는 자재 발주 내역을 볼 수 없어요.');

  const rows = await listSiteMaterials(db, site.id);
  const view = materialsForRole(rows, role);
  return json({ ok: true, ...view });
};

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const db = env.DB;
  await ensureSitesSchema(db);
  const { site, role } = await requireSiteMember(db, String(params.id ?? ''), user.id);
  if (role === 'client') throw forbidden('발주자는 자재 발주를 추가할 수 없어요.');

  const body = await readJson(request);
  if (role === 'worker' && PRICE_FIELDS.some((k) => body[k] !== undefined)) {
    throw forbidden('단가 · 금액 · 거래처는 현장 관리자만 다룰 수 있어요.');
  }

  const name = vStr(body.name, '자재 이름', { min: 1, max: MATERIAL_NAME_MAX });
  const arrivalDate = validateSiteDate(body.arrival_date, '도착일');
  const processCode = normalizeProcessCode(body.process_code);
  let status: MaterialStatus = 'ordered';
  if (body.status !== undefined) {
    const s = String(body.status).trim().toLowerCase();
    if (!(MATERIAL_STATUSES as readonly string[]).includes(s)) {
      throw badRequest('자재 상태는 ordered(발주중) · received(입고완료) 중 하나여야 해요.', { 상태: 'enum' });
    }
    status = s as MaterialStatus;
  }

  const unitPrice = role === 'owner' ? validateMaterialPrice(body.unit_price) : 0;
  const qty = role === 'owner' ? validateMaterialQty(body.qty) : 1;
  const amount = materialAmount(unitPrice, qty);
  const vendor = role === 'owner' ? vStr(body.vendor, '거래처', { min: 0, max: MATERIAL_VENDOR_MAX, optional: true }) : '';
  const memo = role === 'owner' ? vStr(body.memo, '메모', { min: 0, max: MATERIAL_MEMO_MAX, optional: true }) : '';

  const now = Date.now();
  const id = randomHex(12);
  await db
    .prepare(
      `INSERT INTO site_materials
        (id, site_id, name, unit_price, qty, amount, arrival_date, process_code, status, vendor, memo, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, site.id, name, unitPrice, qty, amount, arrivalDate, processCode, status, vendor, memo, user.id, now, now)
    .run();
  await db.prepare('UPDATE sites SET updated_at = ? WHERE id = ?').bind(now, site.id).run();

  const row: SiteMaterialRow = {
    id,
    site_id: site.id,
    name,
    unit_price: unitPrice,
    qty,
    amount,
    arrival_date: arrivalDate,
    process_code: processCode,
    status,
    vendor,
    memo,
    created_by: user.id,
    created_at: now,
    updated_at: now,
  };
  return json({ ok: true, material: role === 'owner' ? materialFullView(row) : materialWorkerView(row) }, 201);
};
