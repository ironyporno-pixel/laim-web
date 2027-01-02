/**
 * POST /api/shop/orders/:orderNo/cancel — 고객이 입금 전 주문을 직접 취소한다 (2027-01-02 · 0042)
 *
 *  · 본문 { phone: 주문 시 입력한 휴대폰 번호(전체 또는 뒷자리 4자리), reason?: 선택 }
 *  · 지금 상태가 접수(requested) · 확인(confirmed) · 입금 대기(awaiting_payment) 일 때만 즉시 cancelled 로 바꾼다.
 *      - 입금 확인(paid) · 발주(ordered) · 완료(completed) 는 409 `cancel_not_allowed`
 *        → "입금 확인·발주 이후에는 취소 요청 또는 반품/교환으로 접수해 주세요."
 *      - 이미 취소(cancelled) 는 409 `already_cancelled`
 *  · 휴대폰 번호가 주문 정보와 다르면 403 `phone_mismatch` — 타인 주문을 임의로 취소하지 못한다.
 *  · 바꾼 뒤: shop_orders(status·status_updated_at·status_reason) · shop_order_events(고객) · admin_logs
 *    · RESEND_API_KEY 가 있으면 관리자 메일 알림(실패해도 취소는 그대로).
 *  · 같은 IP 해시에서 10분에 20번까지(초과 429 claim_rate_limited · 휴대폰 확인 시도도 센다).
 *  · 응답 200: { ok:true, order:{ orderNo, status:'cancelled', statusLabel, statusUpdatedAt }, claim:null }
 */

import { sha256Hex } from '../../../../_lib/auth';
import { logAdminAction } from '../../../../_lib/admin';
import { ApiError, badRequest, conflict, json, notFound, readJson } from '../../../../_lib/http';
import { clientIp } from '../../../../_lib/quote-admin';
import {
  SHOP_CLAIM_CANCEL_BLOCKED_MESSAGE,
  SHOP_CLAIM_LIMITS,
  ensureShopSchema,
  isShopOrderNo,
  isShopOrderStatus,
  shopDirectCancelAllowed,
  shopOrderStatusLabel,
  shopPhoneMatches,
  validateShopDirectCancel,
  type ShopOrderRow,
} from '../../../../_lib/shop';
import { notifyShopClaim } from '../../../../_lib/shopPayments';
import { queueShopAlimtalk, sendShopAlimtalk } from '../../../../_lib/shopAlimtalk';
import type { PagesContext } from '../../../../_lib/types';

/* ── 요청 레이트 리밋 (격리 프로세스 메모리 · 10분 창 · 휴대폰 확인 시도 포함) ── */
const claimBuckets = new Map<string, number[]>();
const CLAIM_MAX_KEYS = 500;

function claimRateLimited(ipHash: string, now: number): boolean {
  const cutoff = now - SHOP_CLAIM_LIMITS.claimWindowMs;
  const hits = (claimBuckets.get(ipHash) ?? []).filter((t) => t > cutoff);
  if (hits.length >= SHOP_CLAIM_LIMITS.maxClaimRequestsPer10Min) {
    claimBuckets.set(ipHash, hits);
    return true;
  }
  hits.push(now);
  claimBuckets.set(ipHash, hits);
  if (claimBuckets.size > CLAIM_MAX_KEYS) {
    const first = claimBuckets.keys().next().value;
    if (first !== undefined && first !== ipHash) claimBuckets.delete(first);
  }
  return false;
}

function normalizeOrderNo(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

export const onRequestPost = async ({ request, env, params, waitUntil }: PagesContext): Promise<Response> => {
  const orderNo = normalizeOrderNo(params?.orderNo);
  if (!isShopOrderNo(orderNo)) {
    throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)');
  }

  const now = Date.now();
  const ipHash = (await sha256Hex('shop-claim:' + clientIp(request))).slice(0, 24);
  if (claimRateLimited(ipHash, now)) {
    throw new ApiError(429, 'claim_rate_limited', '짧은 시간에 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  const body = await readJson(request);
  const checked = validateShopDirectCancel(body);
  if (!checked.ok) {
    throw badRequest(checked.error, { [checked.field]: checked.error });
  }
  const { phone, reason } = checked.value;

  await ensureShopSchema(env.DB);
  const row = await env.DB.prepare('SELECT * FROM shop_orders WHERE order_no = ?')
    .bind(orderNo)
    .first<ShopOrderRow>();
  if (!row) {
    throw new ApiError(404, 'not_found', '주문번호에 맞는 요청을 찾을 수 없어요. 번호를 다시 확인해 주세요.');
  }

  // 본인 확인 — 주문에 저장된 휴대폰 번호와 다르면 403 (타인 주문 임의 취소 방지)
  if (!shopPhoneMatches(row.phone, phone)) {
    throw new ApiError(403, 'phone_mismatch', '휴대폰 번호가 주문 정보와 달라요. 주문하실 때 입력한 번호를 확인해 주세요.');
  }

  const current = isShopOrderStatus(row.status) ? row.status : 'requested';
  if (current === 'cancelled') {
    throw conflict('이미 취소된 주문이에요.', 'already_cancelled');
  }
  if (!shopDirectCancelAllowed(current)) {
    // paid · ordered · completed — 직접 취소 대신 취소 요청/반품·교환으로
    throw conflict(SHOP_CLAIM_CANCEL_BLOCKED_MESSAGE, 'cancel_not_allowed');
  }

  const cleanReason = reason ? reason.replace(/\s+/g, ' ').slice(0, 100) : '';
  const statusReason = `고객 요청 취소${cleanReason ? ` · ${cleanReason}` : ''}`.slice(0, 200);

  await env.DB.prepare(
    `UPDATE shop_orders SET status = 'cancelled', status_updated_at = ?, status_reason = ? WHERE order_no = ?`,
  )
    .bind(now, statusReason, orderNo)
    .run();
  await env.DB.prepare(
    `INSERT INTO shop_order_events (order_no, from_status, to_status, reason, admin_id, admin_name, created_at)
     VALUES (?, ?, 'cancelled', ?, '', '고객', ?)`,
  )
    .bind(orderNo, current, statusReason, now)
    .run();
  await logAdminAction(env.DB, { id: 'customer', name: '고객' }, {
    action: 'shop_order.customer_cancel',
    targetType: 'shop_order',
    targetId: orderNo,
    detail: `${current} → cancelled · 고객 직접 취소${cleanReason ? ` (${cleanReason})` : ''}`,
  });

  const notify = notifyShopClaim(env, {
    orderNo,
    kind: 'cancel',
    kindLabel: '주문 취소',
    customerName: String(row.customer_name || ''),
    phone: String(row.phone || ''),
    reason: cleanReason,
    subtotalKrw: Number(row.subtotal_krw) || 0,
  }).catch(() => ({ sent: false, reason: 'error' }));
  try {
    if (typeof waitUntil === 'function') waitUntil(notify);
    else void notify;
  } catch {
    /* 무시 */
  }
  // 카카오 알림톡 — 취소 완료 안내 (키·템플릿 없으면 조용히 건너뜀 · 3차)
  queueShopAlimtalk(
    waitUntil,
    sendShopAlimtalk(env, {
      kind: 'claim',
      orderNo,
      phone: String(row.phone || ''),
      customerName: String(row.customer_name || ''),
      variables: { claimLabel: '주문 취소' },
    }),
  );

  return json(
    {
      ok: true,
      order: {
        orderNo,
        status: 'cancelled',
        statusLabel: shopOrderStatusLabel('cancelled'),
        statusUpdatedAt: now,
      },
      claim: null,
    },
    200,
  );
};
