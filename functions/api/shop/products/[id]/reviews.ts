/**
 * GET /api/shop/products/:id/reviews — 상품의 공개 리뷰 목록 · 평균 별점 (2027-01-02 · 6차)
 *
 *  · 공개(published · 삭제 안 됨)만 · 최신순 · 페이지네이션 (page · limit ≤ 30)
 *  · 응답: { ok:true, productId, summary:{ average, count }, reviews:[{ id, authorName, rating, body, photoUrl, verifiedPurchase:true, createdAt }],
 *           total, page, limit, hasMore }
 *  · 평균 별점은 공개 리뷰 전체 기준 (소수 첫째 자리) · 리뷰가 없으면 summary.count 0
 */

import { badRequest, json, notFound } from '../../../../_lib/http';
import { ensureShopSchema, loadShopCatalog } from '../../../../_lib/shop';
import {
  SHOP_REVIEW_LIMITS,
  ensureShopReviewsSchema,
  shopReviewSummary,
  toPublicReviewDto,
  type ShopReviewRow,
} from '../../../../_lib/shopReviews';
import type { PagesContext } from '../../../../_lib/types';

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const sku = String(params?.id ?? '').trim().toUpperCase();
  if (!sku) throw badRequest('상품을 찾을 수 없어요.');
  await ensureShopSchema(env.DB);
  await ensureShopReviewsSchema(env.DB);
  const catalog = await loadShopCatalog(env.DB);
  if (!catalog.has(sku)) throw notFound('상품을 찾을 수 없어요.');

  const url = new URL(request.url);
  const pageRaw = Math.floor(Number(url.searchParams.get('page') ?? '1') || 1);
  const page = Math.max(1, pageRaw);
  const limitRaw = Math.floor(
    Number(url.searchParams.get('limit') ?? String(SHOP_REVIEW_LIMITS.pageSize)) || SHOP_REVIEW_LIMITS.pageSize,
  );
  const limit = Math.min(Math.max(limitRaw, 1), SHOP_REVIEW_LIMITS.pageSizeMax);
  const offset = (page - 1) * limit;

  const totalRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM shop_reviews WHERE product_id = ? AND status = 'published' AND deleted_at IS NULL",
  )
    .bind(sku)
    .first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);

  // 평균 별점 — 공개 리뷰 전체 (페이지와 무관)
  const ratingRes = await env.DB.prepare(
    "SELECT rating FROM shop_reviews WHERE product_id = ? AND status = 'published' AND deleted_at IS NULL",
  )
    .bind(sku)
    .all<{ rating: number }>();
  const summary = shopReviewSummary((ratingRes.results ?? []).map((r) => Number(r.rating)));

  const res = await env.DB.prepare(
    `SELECT id, product_id, order_id, user_id, author_name, rating, body, photo_url, status, created_at, deleted_at
       FROM shop_reviews
      WHERE product_id = ? AND status = 'published' AND deleted_at IS NULL
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(sku, limit, offset)
    .all<ShopReviewRow>();

  return json(
    {
      ok: true,
      productId: sku,
      summary,
      reviews: (res.results ?? []).map(toPublicReviewDto),
      total,
      page,
      limit,
      hasMore: offset + (res.results ?? []).length < total,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};
