/**
 * POST /api/shop/payments/confirm — 토스페이먼츠 결제 승인 (2027-01-02 골격)
 *
 *  · 본문 { orderNo, paymentKey, amount } — 토스 결제창이 성공으로 돌아올 때 받은 값.
 *  · 토스 키(TOSS_SECRET_KEY · TOSS_CLIENT_KEY)가 없으면 503 pg_not_configured — 기본은 PG 비활성(준비 중).
 *  · 금액은 서버가 주문 합계(subtotal_krw)와 대조한다 — 클라이언트가 보낸 amount 를 믿지 않는다.
 *  · 토스 승인 API 가 성공하면 주문에 반영(paid, payment_key 등) · 실패하면 payment_status='failed' 후 400/502.
 *  · 실제 키·계약 전이라 지금은 호출되지 않는다 — 가짜 결제 성공을 만들지 않는다.
 */

import { ApiError, badRequest, json, readJson } from '../../../_lib/http';
import { ensureShopSchema, isShopOrderNo, isShopOrderStatus, shopOrderStatusLabel, type ShopOrderRow } from '../../../_lib/shop';
import { markShopOrderPaid, shopPgStatus, tossConfirmPayment } from '../../../_lib/shopPayments';
import type { PagesContext } from '../../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const pg = shopPgStatus(env);
  if (!pg.enabled) throw new ApiError(503, 'pg_not_configured', '온라인 카드 결제는 아직 준비 중이에요. 지금은 계좌이체(무통장 입금)만 받아요.');

  const body = await readJson(request);
  const orderNo = String(body.orderNo ?? '').trim().toUpperCase();
  const paymentKey = String(body.paymentKey ?? '').trim();
  const amount = Number(body.amount);
  if (!isShopOrderNo(orderNo)) throw badRequest('주문번호 형식이 올바르지 않아요.', { orderNo: 'invalid' });
  if (!paymentKey || paymentKey.length > 200) throw badRequest('결제 키가 없어요.', { paymentKey: 'invalid' });
  if (!Number.isInteger(amount) || amount < 0) throw badRequest('결제 금액이 올바르지 않아요.', { amount: 'invalid' });

  await ensureShopSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM shop_orders WHERE order_no = ?').bind(orderNo).first<ShopOrderRow>();
  if (!row) throw new ApiError(404, 'not_found', '주문을 찾을 수 없어요.');
  const current = isShopOrderStatus(row.status) ? row.status : 'requested';
  if (current === 'cancelled' || current === 'completed') {
    throw new ApiError(409, 'order_closed', '취소되었거나 이미 끝난 주문은 결제할 수 없어요.');
  }
  if (amount !== Number(row.subtotal_krw)) {
    throw badRequest('결제 금액이 주문 합계와 달라요. 주문을 다시 확인해 주세요.', { amount: 'mismatch' });
  }
  if (String(row.payment_status || 'none') === 'paid') {
    return json({ ok: true, orderNo, status: row.status, alreadyPaid: true }, 200);
  }

  const result = await tossConfirmPayment(env, { paymentKey, orderNo, amount });
  if (!result.ok) {
    await env.DB.prepare("UPDATE shop_orders SET payment_status = 'failed', payment_key = ? WHERE order_no = ?")
      .bind(paymentKey, orderNo)
      .run();
    const msg = String((result.body as { message?: string }).message || '결제 승인에 실패했어요.');
    throw new ApiError(502, 'payment_confirm_failed', `결제를 승인하지 못했어요: ${msg}`);
  }
  const method = String((result.body as { method?: string }).method || '카드');
  const note = `토스페이먼츠 결제 승인 (${method})`;
  const marked = await markShopOrderPaid(env.DB, orderNo, { paymentKey, amount, method, note, actorName: '토스페이먼츠' });
  if (!marked.ok) throw new ApiError(409, 'order_closed', '취소되었거나 이미 끝난 주문에는 결제를 반영할 수 없어요.');
  return json({
    ok: true,
    orderNo,
    status: marked.status,
    statusLabel: shopOrderStatusLabel(marked.status),
    paymentStatus: 'paid',
  });
};
