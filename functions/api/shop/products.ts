/**
 * GET /api/shop/products — 라임 자재 편집샵 카탈로그 (20종 · 5카테고리 × 4)
 *  · 가격은 모두 참고가(예시) — isSamplePrice:true.
 *  · 응답: { ok:true, items:[...20], categories:[...5], count, notice, paymentNote, version }
 */

import { json } from '../../_lib/http';
import {
  SHOP_CATEGORIES,
  SHOP_PAYMENT_NOTE,
  SHOP_PRICE_NOTICE,
  SHOP_PRODUCTS,
  type ShopProduct,
} from '../../_lib/shop';
import type { PagesContext } from '../../_lib/types';

const CATALOG_VERSION = '2027-01-02.2';

/** 공개 DTO — 내부 필드가 늘어도 응답 모양은 고정한다 */
function toPublicProduct(p: ShopProduct) {
  return {
    sku: p.sku,
    category: p.category,
    categoryLabel: p.categoryLabel,
    brand: p.brand,
    name: p.name,
    spec: p.spec,
    unit: p.unit,
    refPriceKrw: p.refPriceKrw,
    leadTime: p.leadTime,
    image: p.image,
    isSamplePrice: true as const,
    description: p.description,
    details: p.details,
    options: p.options,
  };
}

export const onRequestGet = async (_ctx: PagesContext): Promise<Response> => {
  const items = SHOP_PRODUCTS.map(toPublicProduct);
  const categories = SHOP_CATEGORIES.map((c) => ({
    key: c.key,
    label: c.label,
    en: c.en,
    brands: c.brands,
    blurb: c.blurb,
    image: c.image,
    count: items.filter((i) => i.category === c.key).length,
  }));

  return json(
    {
      ok: true,
      count: items.length,
      categories,
      items,
      notice: SHOP_PRICE_NOTICE,
      paymentNote: SHOP_PAYMENT_NOTE,
      version: CATALOG_VERSION,
    },
    200,
    { 'Cache-Control': 'public, max-age=300' },
  );
};
