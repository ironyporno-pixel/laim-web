/**
 * POST /api/shop/reviews — 시공 사진 리뷰 쓰기 (2027-01-02 · 6차)
 *
 *  · 로그인 필수 (Bearer). body { orderNo, sku(=상품 id), rating 1~5, body, photoUrl? }
 *  · 자격: 그 상품(sku)을 실제 주문한 **배송 완료(status='completed')** 주문의 주문자(로그인 회원 휴대폰 = 주문 연락처)
 *      - 주문 없음/미완료: 403 not_eligible "배송 완료된 주문에만 리뷰를 쓸 수 있어요."
 *      - 다른 사람 주문: 403 not_owner "이 주문의 주문자만 리뷰를 쓸 수 있어요."
 *      - 그 주문에 없는 상품: 400 item_not_in_order
 *      - 같은 주문·상품에 이미 리뷰: 409 review_exists "이미 이 상품의 리뷰를 썼어요."
 *  · 사진은 선택 — https 주소 또는 작게 줄인 data:image(jpeg·png·webp · ≤ 600,000자) / 기존 이미지 압축(pickImages post 1080px) 재사용
 *  · 새 리뷰는 'pending'(승인 대기) — 운영 콘솔에서 승인해야 공개 목록·평균 별점에 들어간다.
 *  · 반환 201: { ok:true, review:{ id, productId, orderNo, rating, body, photoUrl, status:'pending', createdAt }, message }
 */

import { requireUser } from '../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import { ensureShopSchema, isShopOrderNo, loadShopCatalog } from '../../_lib/shop';
import {
  SHOP_REVIEW_LIMITS,
  cleanReviewBody,
  ensureShopReviewsSchema,
  orderHasSku,
  parseShopRating,
  reviewPhoneMatches,
  validateReviewPhoto,
  type ShopReviewRow,
} from '../../_lib/shopReviews';
import type { PagesContext } from '../../_lib/types';

interface OrderRowLite {
  order_no: string;
  status: string;
  phone: string;
  items_json: string;
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensureShopSchema(env.DB);
  await ensureShopReviewsSchema(env.DB);

  const raw = await readJson(request);
  const orderNo = String(raw.orderNo ?? '').trim().toUpperCase();
  const sku = String(raw.sku ?? raw.productId ?? '').trim().toUpperCase().slice(0, 40);
  if (!isShopOrderNo(orderNo)) {
    throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)', { orderNo: 'invalid' });
  }
  if (!sku) throw badRequest('상품을 찾을 수 없어요.', { sku: 'invalid' });
  const catalog = await loadShopCatalog(env.DB);
  if (!catalog.has(sku)) throw new ApiError(404, 'product_not_found', '상품을 찾을 수 없어요.');

  const rating = parseShopRating(raw.rating);
  if (!rating) throw badRequest('별점은 1~5 중에서 골라 주세요.', { rating: '별점은 1~5 중에서 골라 주세요.' });
  const body = cleanReviewBody(raw.body);
  if (body.length < SHOP_REVIEW_LIMITS.bodyMin) {
    throw badRequest('후기를 2자 이상 적어 주세요.', { body: '후기를 2자 이상 적어 주세요.' });
  }
  const photo = validateReviewPhoto(raw.photoUrl ?? raw.photo);
  if (!photo.ok) throw badRequest(photo.error, { photoUrl: photo.error });

  const order = await env.DB.prepare('SELECT order_no, status, phone, items_json FROM shop_orders WHERE order_no = ?')
    .bind(orderNo)
    .first<OrderRowLite>();
  if (!order) {
    throw new ApiError(403, 'not_eligible', '배송 완료된 주문에만 리뷰를 쓸 수 있어요.');
  }
  if (!reviewPhoneMatches(user.phone, order.phone)) {
    throw new ApiError(403, 'not_owner', '이 주문의 주문자만 리뷰를 쓸 수 있어요.');
  }
  if (order.status !== 'completed') {
    throw new ApiError(403, 'not_eligible', '배송 완료된 주문에만 리뷰를 쓸 수 있어요.');
  }
  if (!orderHasSku(order.items_json, sku)) {
    throw badRequest('이 주문에 없는 상품이에요.', { sku: '이 주문에 없는 상품이에요.' });
  }

  const dup = await env.DB.prepare(
    'SELECT id FROM shop_reviews WHERE order_id = ? AND product_id = ? AND deleted_at IS NULL LIMIT 1',
  )
    .bind(orderNo, sku)
    .first<{ id: number }>();
  if (dup) {
    throw new ApiError(409, 'review_exists', '이미 이 상품의 리뷰를 썼어요.');
  }

  const now = Date.now();
  const ins = await env.DB.prepare(
    `INSERT INTO shop_reviews (product_id, order_id, user_id, author_name, rating, body, photo_url, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
  )
    .bind(sku, orderNo, user.id, String(user.name || '').slice(0, 40), rating, body, photo.value, now)
    .run();
  const id = Number(ins.meta?.last_row_id ?? 0);
  const row: ShopReviewRow = {
    id,
    product_id: sku,
    order_id: orderNo,
    user_id: user.id,
    author_name: String(user.name || ''),
    rating,
    body,
    photo_url: photo.value,
    status: 'pending',
    created_at: now,
    deleted_at: null,
  };

  return json(
    {
      ok: true,
      review: {
        id: row.id,
        productId: sku,
        orderNo,
        rating,
        body,
        photoUrl: photo.value,
        status: 'pending' as const,
        createdAt: now,
      },
      message: '리뷰를 접수했어요. 운영진 확인 후 상품 상세에 게시돼요.',
    },
    201,
  );
};
