/**
 * POST /api/shop/payments/webhook — 토스페이먼츠 웹훅 (2027-01-02 골격)
 *
 *  · 토스 웹훅은 서명이 없다 — 본문을 그대로 믿지 않고 paymentKey 로 토스 API 를 다시 조회해 확인한 뒤 반영한다.
 *  · eventType: PAYMENT_STATUS_CHANGED(기본) / PAYMENT_APPROVED 등 · data.status: DONE · CANCELED · PARTIAL_CANCELED …
 *      DONE            → markShopOrderPaid
 *      CANCELED        → markShopOrderPaymentCanceled (전액 취소 → 주문 취소)
 *      PARTIAL_CANCELED→ payment_status='partial_canceled'
 *  · PG 비활성(키 없음)이면 503 — 아무 것도 바꾸지 않는다. 토스 대시보드 웹훅 URL: https://laim.co.kr/api/shop/payments/webhook
 */

import { ApiError, json } from '../../../_lib/http';
import { markShopOrderPaid, markShopOrderPaymentCanceled, shopPgStatus, tossGetPayment } from '../../../_lib/shopPayments';
import type { PagesContext } from '../../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const pg = shopPgStatus(env);
  if (!pg.enabled) throw new ApiError(503, 'pg_not_configured', '온라인 결제(PG)가 아직 켜져 있지 않아요.');

  let payload: Record<string, unknown> = {};
  try {
    payload = (await request.json()) as Record<string, unknown>;
  } catch {
    throw new ApiError(400, 'bad_request', '웹훅 본문을 읽지 못했어요.');
  }
  const data = (payload.data && typeof payload.data === 'object' ? payload.data : {}) as Record<string, unknown>;
  const paymentKey = String(data.paymentKey ?? '').trim();
  const orderNo = String(data.orderId ?? '').trim().toUpperCase();
  const eventStatus = String(data.status ?? '').trim().toUpperCase();
  if (!paymentKey || !orderNo) throw new ApiError(400, 'bad_request', '결제 키나 주문번호가 없어요.');

  // 토스에 다시 물어 진짜 상태를 확인한다
  const check = await tossGetPayment(env, paymentKey);
  if (!check.ok) throw new ApiError(502, 'payment_lookup_failed', '토스 결제 정보를 확인하지 못했어요.');
  const verified = check.body as Record<string, unknown>;
  if (String(verified.orderId ?? '').toUpperCase() !== orderNo) {
    throw new ApiError(400, 'order_mismatch', '결제의 주문번호가 일치하지 않아요.');
  }
  const status = String(verified.status ?? eventStatus).toUpperCase();
  const amount = Number(verified.totalAmount ?? verified.amount ?? 0) || 0;
  const method = String(verified.method ?? '카드');
  const cancels = Array.isArray(verified.cancels) ? (verified.cancels as Array<Record<string, unknown>>) : [];
  const cancelReason = String(cancels[0]?.cancelReason ?? data.cancelReason ?? '토스페이먼츠 취소');
  const actor = '토스페이먼츠 웹훅';

  if (status === 'DONE') {
    const r = await markShopOrderPaid(env.DB, orderNo, {
      paymentKey,
      amount,
      method,
      note: `토스페이먼츠 결제 확인 (${method}, 웹훅)`,
      actorName: actor,
    });
    return json({ ok: true, handled: r.ok ? 'paid' : r.reason, status: r.status }, 200);
  }
  if (status === 'CANCELED') {
    const r = await markShopOrderPaymentCanceled(env.DB, orderNo, { reason: `토스페이먼츠 취소: ${cancelReason}`, partial: false, actorName: actor });
    return json({ ok: true, handled: r.ok ? 'canceled' : r.reason, status: r.status }, 200);
  }
  if (status === 'PARTIAL_CANCELED') {
    const r = await markShopOrderPaymentCanceled(env.DB, orderNo, { reason: `토스페이먼츠 부분 취소: ${cancelReason}`, partial: true, actorName: actor });
    return json({ ok: true, handled: 'partial_canceled', status: r.status }, 200);
  }
  // 그 밖의 상태(READY · IN_PROGRESS · FAILED 등)는 주문을 바꾸지 않고 200 으로 받아 둔다
  return json({ ok: true, handled: 'ignored', status }, 200);
};
