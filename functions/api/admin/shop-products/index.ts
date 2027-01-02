/**
 * /api/admin/shop-products — 자재 상품 목록 · 등록 (관리자 전용 · 2027-01-02)
 *
 *  · GET  : shop_products 전체(숨김 포함) + 카테고리 5종 + 개수 — 콘솔 '자재 상품' 패널
 *  · POST : 새 상품 등록 — 본문은 validateShopProductInput (sku 필수 · 이미 있으면 409 sku_exists)
 *           등록하면 앱·웹은 GET /api/shop/products 로 바로 본다(앱 OTA 불필요).
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { conflict, json, readJson, badRequest } from '../../../_lib/http';
import {
  SHOP_CATEGORIES,
  ensureShopProductsSeeded,
  loadAllShopProducts,
  rowToShopProduct,
  saveShopProduct,
  validateShopProductInput,
  type ShopProductRow,
} from '../../../_lib/shop';
import type { PagesContext } from '../../../_lib/types';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const all = await loadAllShopProducts(env.DB);
  return json({
    ok: true,
    products: all.map((x) => ({ ...x.product, status: x.status, sortOrder: x.sortOrder, updatedAt: x.updatedAt })),
    count: all.length,
    activeCount: all.filter((x) => x.status === 'active').length,
    hiddenCount: all.filter((x) => x.status === 'hidden').length,
    categories: SHOP_CATEGORIES.map((c) => ({ key: c.key, label: c.label })),
    imageStorageReady: !!env.SHOP_IMAGES,
  });
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopProductsSeeded(env.DB);
  const raw = await readJson(request);
  const sku = String((raw as Record<string, unknown>).sku ?? '').trim().toUpperCase();
  if (sku) {
    const exists = await env.DB.prepare('SELECT sku FROM shop_products WHERE sku = ?').bind(sku).first<{ sku: string }>();
    if (exists) throw conflict('이미 같은 SKU 의 상품이 있어요. 그 상품을 수정해 주세요.', 'sku_exists');
  }
  const checked = validateShopProductInput(raw);
  if (!checked.ok) throw badRequest(checked.error, { [checked.field]: checked.error });
  const now = Date.now();
  await saveShopProduct(env.DB, checked.value, now);
  await logAdminAction(env.DB, admin, {
    action: 'shop_product.create',
    targetType: 'shop_product',
    targetId: checked.value.sku,
    detail: `${checked.value.name} · ${checked.value.refPriceKrw}원 · ${checked.value.status}`,
  });
  const row = await env.DB.prepare('SELECT * FROM shop_products WHERE sku = ?').bind(checked.value.sku).first<ShopProductRow>();
  const p = row ? rowToShopProduct(row) : null;
  return json({ ok: true, product: p ? { ...p, status: checked.value.status, sortOrder: checked.value.sortOrder, updatedAt: now } : null }, 201);
};
