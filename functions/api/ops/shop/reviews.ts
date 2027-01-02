/**
 * /api/ops/shop/reviews — 시공 사진 리뷰 관리자 처리 (2027-01-02 · 6차)
 *
 *  · 관리자 인증(Bearer · requireAdmin) — 미로그인 401 · 비관리자 403. 같은 처리: /api/admin/shop-reviews (re-export)
 *  · GET ?status=pending|published|hidden|all&productId=&page=&limit=
 *        — 리뷰 카드(사진 · 별점 · 글 · 주문번호 · 작성자) · 승인 대기 먼저
 *        { ok:true, reviews:[…], total, page, limit, hasMore, counts:{pending, published, hidden, all}, status }
 *  · POST body:
 *      { action:'approve', reviewId } — 승인 → status 'published' (공개 목록·평균 별점에 들어간다)
 *      { action:'hide', reviewId }    — 숨김 → status 'hidden' (공개 목록에서 빠진다)
 *      { action:'restore', reviewId } — 숨김 해제 → 'pending' 으로 되돌린다(다시 승인)
 *      { action:'delete', reviewId }  — 지우기(deleted_at = 지금) — 같은 주문·상품에 다시 쓸 수 있게 된다
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import { ensureShopSchema } from '../../../_lib/shop';
import {
  SHOP_REVIEW_STATUS_LABEL,
  ensureShopReviewsSchema,
  toAdminReviewDto,
  type ShopReviewRow,
} from '../../../_lib/shopReviews';
import type { PagesContext } from '../../../_lib/types';

const STATUSES = ['pending', 'published', 'hidden', 'all'] as const;

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  await ensureShopReviewsSchema(env.DB);

  const url = new URL(request.url);
  const statusRaw = (url.searchParams.get('status') ?? 'pending').trim();
  const status = (STATUSES as readonly string[]).includes(statusRaw) ? statusRaw : 'pending';
  const productId = (url.searchParams.get('productId') ?? '').trim().toUpperCase().slice(0, 40);
  const pageRaw = Math.floor(Number(url.searchParams.get('page') ?? '1') || 1);
  const page = Math.max(1, pageRaw);
  const limitRaw = Math.floor(Number(url.searchParams.get('limit') ?? '20') || 20);
  const limit = Math.min(Math.max(limitRaw, 1), 50);
  const offset = (page - 1) * limit;

  const conds: string[] = ['deleted_at IS NULL'];
  const binds: unknown[] = [];
  if (status !== 'all') {
    conds.push('status = ?');
    binds.push(status);
  }
  if (productId) {
    conds.push('product_id = ?');
    binds.push(productId);
  }
  const where = `WHERE ${conds.join(' AND ')}`;

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shop_reviews ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);

  const res = await env.DB.prepare(
    `SELECT id, product_id, order_id, user_id, author_name, rating, body, photo_url, status, created_at, deleted_at
       FROM shop_reviews ${where}
      ORDER BY CASE WHEN status = 'pending' THEN 0 ELSE 1 END, created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all<ShopReviewRow>();
  const rows = res.results ?? [];

  const countRow = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) AS published,
       SUM(CASE WHEN status = 'hidden' THEN 1 ELSE 0 END) AS hidden,
       COUNT(*) AS total
     FROM shop_reviews WHERE deleted_at IS NULL${productId ? ' AND product_id = ?' : ''}`,
  )
    .bind(...(productId ? [productId] : []))
    .first<{ pending: number | null; published: number | null; hidden: number | null; total: number | null }>();
  const counts = {
    pending: Number(countRow?.pending ?? 0),
    published: Number(countRow?.published ?? 0),
    hidden: Number(countRow?.hidden ?? 0),
    all: Number(countRow?.total ?? 0),
  };

  return json(
    {
      ok: true,
      reviews: rows.map(toAdminReviewDto),
      total,
      page,
      limit,
      hasMore: offset + rows.length < total,
      counts,
      status,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  await ensureShopReviewsSchema(env.DB);

  const raw = await readJson(request);
  const action = String(raw.action ?? '').trim();
  const reviewId = Math.floor(Number(raw.reviewId ?? raw.id ?? 0) || 0);
  if (!reviewId) throw badRequest('리뷰를 찾을 수 없어요.', { reviewId: 'invalid' });

  const r = await env.DB.prepare(
    `SELECT id, product_id, order_id, user_id, author_name, rating, body, photo_url, status, created_at, deleted_at
       FROM shop_reviews WHERE id = ?`,
  )
    .bind(reviewId)
    .first<ShopReviewRow>();
  if (!r) throw notFound('리뷰를 찾을 수 없어요.');

  const now = Date.now();
  if (action === 'approve' || action === 'hide' || action === 'restore') {
    const next = action === 'approve' ? 'published' : action === 'hide' ? 'hidden' : 'pending';
    if (action === 'restore' && r.deleted_at) throw badRequest('지워진 리뷰는 되돌릴 수 없어요.', { action: 'invalid' });
    await env.DB.prepare('UPDATE shop_reviews SET status = ? WHERE id = ?').bind(next, reviewId).run();
    await logAdminAction(env.DB, admin, {
      action: `shop_review.${action}`,
      targetType: 'shop_review',
      targetId: String(reviewId),
      detail: `${r.product_id} · ${r.order_id} · ★${r.rating} → ${SHOP_REVIEW_STATUS_LABEL[next]}`,
    });
    return json({
      ok: true,
      review: toAdminReviewDto({ ...r, status: next }),
      message:
        action === 'approve'
          ? '리뷰를 승인했어요. 상품 상세에 게시돼요.'
          : action === 'hide'
            ? '리뷰를 숨겼어요.'
            : '승인 대기로 되돌렸어요.',
    });
  }

  if (action === 'delete') {
    await env.DB.prepare('UPDATE shop_reviews SET deleted_at = ?, status = ? WHERE id = ?')
      .bind(now, 'hidden', reviewId)
      .run();
    await logAdminAction(env.DB, admin, {
      action: 'shop_review.delete',
      targetType: 'shop_review',
      targetId: String(reviewId),
      detail: `${r.product_id} · ${r.order_id} · ★${r.rating}`,
    });
    return json({ ok: true, review: toAdminReviewDto({ ...r, status: 'hidden', deleted_at: now }), message: '리뷰를 지웠어요.' });
  }

  throw badRequest('처리 종류(action)는 approve · hide · restore · delete 중 하나예요.', { action: 'invalid' });
};
