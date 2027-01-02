/**
 * POST /api/shop/orders/:orderNo/claims — 고객이 취소 요청 · 반품 · 교환을 접수한다 (2027-01-02 · 0042)
 *
 *  · 본문 { kind: 'cancel' | 'return' | 'exchange', reason: 목록 중 하나(필수), detail?: 500자, phone: 주문 시 휴대폰 번호 }
 *      사유 목록 — 단순 변심 · 옵션·수량 변경 · 배송 지연 · 상품 파손·하자 · 오배송 · 기타
 *  · 지금 주문 상태에서 받는 요청:
 *      paid · ordered  → cancel(취소 요청) 만
 *      completed       → return(반품 요청) · exchange(교환 요청) 만
 *      requested · confirmed · awaiting_payment → 아직 입금 전이라 직접 취소(POST .../cancel)로 안내(409 direct_cancel_available)
 *      cancelled       → 409 already_cancelled
 *  · 휴대폰 번호가 주문 정보와 다르면 403 phone_mismatch.
 *  · 같은 주문에 진행 중(status=requested)인 요청이 있으면 409 claim_pending (동일 요청 중복 접수 금지).
 *  · shop_order_claims 에 한 줄(status=requested) · admin_logs 기록 · RESEND_API_KEY 가 있으면 관리자 메일 알림.
 *  · 같은 IP 해시에서 10분에 20번까지(초과 429 claim_rate_limited · 휴대폰 확인 시도도 센다).
 *  · 응답 201: { ok:true, claim:{ id, kind, kindLabel, status, statusLabel, reason, createdAt }, order:{ orderNo, status, statusLabel } }
 */

import { sha256Hex } from '../../../../_lib/auth';
import { logAdminAction } from '../../../../_lib/admin';
import { ApiError, badRequest, conflict, json, notFound, readJson } from '../../../../_lib/http';
import { clientIp } from '../../../../_lib/quote-admin';
import {
  SHOP_CLAIM_LIMITS,
  ensureShopSchema,
  isShopClaimKind,
  isShopOrderNo,
  isShopOrderStatus,
  shopClaimAllowedKinds,
  shopClaimKindLabel,
  shopDirectCancelAllowed,
  shopOrderStatusLabel,
  shopPhoneMatches,
  toShopClaimSummary,
  validateShopClaimInput,
  type ShopClaimRow,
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
  const checked = validateShopClaimInput(body);
  if (!checked.ok) {
    throw badRequest(checked.error, { [checked.field]: checked.error });
  }
  const { kind, reason, detail, phone } = checked.value;

  await ensureShopSchema(env.DB);
  const order = await env.DB.prepare('SELECT * FROM shop_orders WHERE order_no = ?')
    .bind(orderNo)
    .first<ShopOrderRow>();
  if (!order) {
    throw new ApiError(404, 'not_found', '주문번호에 맞는 요청을 찾을 수 없어요. 번호를 다시 확인해 주세요.');
  }

  // 본인 확인 — 주문에 저장된 휴대폰 번호와 다르면 403
  if (!shopPhoneMatches(order.phone, phone)) {
    throw new ApiError(403, 'phone_mismatch', '휴대폰 번호가 주문 정보와 달라요. 주문하실 때 입력한 번호를 확인해 주세요.');
  }

  const current = isShopOrderStatus(order.status) ? order.status : 'requested';
  if (current === 'cancelled') {
    throw conflict('이미 취소된 주문이에요.', 'already_cancelled');
  }
  if (shopDirectCancelAllowed(current)) {
    throw conflict('아직 입금 전 주문이에요. ‘주문 취소’로 바로 취소할 수 있어요.', 'direct_cancel_available');
  }
  const allowed = shopClaimAllowedKinds(current);
  if (!allowed.includes(kind)) {
    const hint = allowed.length ? `접수할 수 있는 요청: ${allowed.map((k) => shopClaimKindLabel(k)).join(' · ')}` : '접수할 수 있는 요청이 없어요.';
    throw conflict(`지금 상태에서는 ${shopClaimKindLabel(kind)}을 접수할 수 없어요. ${hint}`, 'claim_not_allowed');
  }

  // 진행 중인 요청이 있으면 새 요청을 받지 않는다 (동일 요청 중복 접수 금지)
  const pending = await env.DB.prepare(
    "SELECT id, kind FROM shop_order_claims WHERE order_no = ? AND status = 'requested' ORDER BY created_at DESC, id DESC LIMIT 1",
  )
    .bind(orderNo)
    .first<{ id: number; kind: string }>();
  if (pending) {
    const same = isShopClaimKind(pending.kind) && pending.kind === kind;
    throw conflict(
      same
        ? '이미 같은 요청을 접수했어요. 처리 결과를 기다려 주세요.'
        : '이미 다른 요청이 처리 중이에요. 처리 결과를 먼저 기다려 주세요.',
      'claim_pending',
    );
  }

  const res = await env.DB.prepare(
    `INSERT INTO shop_order_claims (order_no, kind, reason, detail, status, admin_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'requested', '', ?, ?)`,
  )
    .bind(orderNo, kind, reason, detail, now, now)
    .run();
  const claimId = Number(res?.meta?.last_row_id) || 0;
  const row: ShopClaimRow = {
    id: claimId,
    order_no: orderNo,
    kind,
    reason,
    detail,
    status: 'requested',
    admin_note: '',
    created_at: now,
    updated_at: now,
  };

  const kindLabel = shopClaimKindLabel(kind);
  await logAdminAction(env.DB, { id: 'customer', name: '고객' }, {
    action: 'shop_claim.create',
    targetType: 'shop_order',
    targetId: orderNo,
    detail: `${kindLabel} 접수 · ${reason}${detail ? ` · ${detail.slice(0, 200)}` : ''}`,
  });

  const notify = notifyShopClaim(env, {
    orderNo,
    kind,
    kindLabel,
    customerName: String(order.customer_name || ''),
    phone: String(order.phone || ''),
    reason,
    detail,
    subtotalKrw: Number(order.subtotal_krw) || 0,
  }).catch(() => ({ sent: false, reason: 'error' }));
  try {
    if (typeof waitUntil === 'function') waitUntil(notify);
    else void notify;
  } catch {
    /* 무시 */
  }
  // 카카오 알림톡 — 요청 접수 안내 (키·템플릿 없으면 조용히 건너뜀 · 3차)
  queueShopAlimtalk(
    waitUntil,
    sendShopAlimtalk(env, {
      kind: 'claim',
      orderNo,
      phone: String(order.phone || ''),
      customerName: String(order.customer_name || ''),
      variables: { claimLabel: kindLabel },
    }),
  );

  return json(
    {
      ok: true,
      claim: toShopClaimSummary(row),
      order: { orderNo, status: current, statusLabel: shopOrderStatusLabel(current) },
    },
    201,
  );
};
