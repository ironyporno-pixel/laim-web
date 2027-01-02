/**
 * /api/admin/shop-products/:sku — 자재 상품 수정 (관리자 전용 · 2027-01-02)
 *
 *  · PATCH : 있는 필드만 덮어쓴다(기존 행과 병합 후 validateShopProductInput). 응답은 바뀐 상품.
 *            status 'hidden' 이면 앱·웹 카탈로그에서 바로 빠진다(앱 OTA 없이).
 *  · GET   : 상품 한 개 (편집 화면용)
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import {
  rowToShopProduct,
  saveShopProduct,
  validateShopProductInput,
  type ShopProductInput,
  type ShopProductRow,
} from '../../../_lib/shop';
import type { PagesContext } from '../../../_lib/types';

async function loadRow(db: PagesContext['env']['DB'], sku: string): Promise<ShopProductRow | null> {
  return db.prepare('SELECT * FROM shop_products WHERE sku = ?').bind(sku).first<ShopProductRow>();
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const sku = String(params?.sku ?? '').trim().toUpperCase();
  const row = await loadRow(env.DB, sku);
  if (!row) throw notFound('상품을 찾을 수 없어요.');
  return json({
    ok: true,
    product: {
      ...rowToShopProduct(row),
      status: String(row.status) === 'hidden' ? 'hidden' : 'active',
      sortOrder: Number(row.sort_order) || 0,
      updatedAt: Number(row.updated_at) || 0,
    },
  });
};

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  const sku = String(params?.sku ?? '').trim().toUpperCase();
  const row = await loadRow(env.DB, sku);
  if (!row) throw notFound('상품을 찾을 수 없어요.');
  const existing: ShopProductInput = {
    ...rowToShopProduct(row),
    sortOrder: Number(row.sort_order) || 0,
    status: String(row.status) === 'hidden' ? 'hidden' : 'active',
  };
  const raw = await readJson(request);
  const checked = validateShopProductInput({ ...raw, sku }, existing);
  if (!checked.ok) throw badRequest(checked.error, { [checked.field]: checked.error });
  const now = Date.now();
  await saveShopProduct(env.DB, checked.value, now);
  await logAdminAction(env.DB, admin, {
    action: 'shop_product.update',
    targetType: 'shop_product',
    targetId: sku,
    detail: `${checked.value.name} · ${checked.value.refPriceKrw}원 · ${checked.value.status}`,
  });
  const updated = await loadRow(env.DB, sku);
  return json({
    ok: true,
    product: updated
      ? { ...rowToShopProduct(updated), status: checked.value.status, sortOrder: checked.value.sortOrder, updatedAt: now }
      : null,
  });
};
