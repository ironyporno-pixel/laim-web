/**
 * GET /api/shop/products — 라임 자재 편집샵 카탈로그 (판매중 상품 · 5카테고리)
 *  · 상품은 D1 `shop_products` 표에서 읽는다(관리자 콘솔에서 등록·수정·숨김 → 앱 OTA 없이 바로 반영).
 *  · 표가 비어 있으면 코드 카탈로그 20종을 시드로 채운다(ensureShopProductsSeeded).
 *  · 응답: { ok:true, items:[...], categories:[...5], count, notice, paymentNote, version }
 */

import { json } from '../../_lib/http';
import {
  SHOP_CATEGORIES,
  SHOP_PAYMENT_NOTE,
  SHOP_PRICE_NOTICE,
  loadShopCatalog,
  type ShopProduct,
} from '../../_lib/shop';
import type { PagesContext } from '../../_lib/types';

const CATALOG_VERSION = '2027-01-02.4';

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
    /** 품절 (2027-01-02 · 0043) — 목록에 남아 있지만 담기·바로구매·주문 불가 */
    isSoldOut: !!p.isSoldOut,
  };
}

export const onRequestGet = async ({ env }: PagesContext): Promise<Response> => {
  const catalog = await loadShopCatalog(env.DB);
  const items = [...catalog.values()].map(toPublicProduct);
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
    { 'Cache-Control': 'no-store' },
  );
};
