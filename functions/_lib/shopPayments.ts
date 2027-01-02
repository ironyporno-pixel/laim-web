/**
 * 자재 편집샵 결제(토스페이먼츠) 골격 · 주문 접수 알림 (2027-01-02)
 *
 *  · 실제 키·가맹 계약·통신판매업 신고 전이라 **기본은 PG 비활성(준비 중)** 상태다.
 *    TOSS_SECRET_KEY · TOSS_CLIENT_KEY 가 둘 다 환경변수에 있어야만 enabled 가 된다(없으면 계좌이체만 동작).
 *  · 가짜 결제 성공을 만들지 않는다 — 키가 없으면 결제 승인·웹훅 API 는 503 pg_not_configured.
 *  · 쓰는 곳:
 *      POST /api/shop/payments/confirm  — 결제 승인 (토스 결제창에서 돌아온 paymentKey 를 승인)
 *      POST /api/shop/payments/webhook  — 토스 웹훅 (입금/취소 상태 반영 · 토스 API 재조회로 확인)
 *      PATCH /api/admin/shop-orders/:orderNo (취소) — 결제된 주문 취소 시 토스 결제 취소 호출
 *      POST /api/shop/orders — 접수되면 관리자 메일 알림(Resend · 키 없으면 건너뜀)
 */

import { ensureShopSchema, isShopOrderStatus, type ShopOrderRow } from './shop';
import type { D1Database, Env } from './types';

export interface ShopPgStatus {
  provider: 'toss';
  /** 결제(카드) 켜짐 — 토스 키 둘 다 있을 때만 true */
  enabled: boolean;
  /** 브라우저·앱 토스 결제창에 넘기는 공개 클라이언트 키 (켜졌을 때만 내려준다) */
  clientKey: string;
  hasSecretKey: boolean;
  hasClientKey: boolean;
  /** 꺼져 있을 때 보여 줄 안내 */
  reason: string;
}

export function shopPgStatus(env: Env): ShopPgStatus {
  const secret = String(env.TOSS_SECRET_KEY || '').trim();
  const client = String(env.TOSS_CLIENT_KEY || '').trim();
  const off = String(env.SHOP_PG_ENABLED ?? '1') === '0';
  const enabled = !off && !!secret && !!client;
  return {
    provider: 'toss',
    enabled,
    clientKey: enabled ? client : '',
    hasSecretKey: !!secret,
    hasClientKey: !!client,
    reason: enabled
      ? '토스페이먼츠 결제를 쓸 수 있어요.'
      : off
        ? '관리자가 PG 를 꺼 두었어요 (SHOP_PG_ENABLED=0).'
        : '온라인 카드 결제는 준비 중이에요. 지금은 계좌이체(무통장 입금)만 받아요.',
  };
}

function tossBase(env: Env): string {
  return String(env.TOSS_API_BASE || 'https://api.tosspayments.com').replace(/\/+$/, '');
}

function tossAuth(env: Env): string {
  const secret = String(env.TOSS_SECRET_KEY || '');
  return 'Basic ' + btoa(`${secret}:`);
}

export interface TossResult {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

async function tossFetch(env: Env, method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<TossResult> {
  const headers: Record<string, string> = {
    Authorization: tossAuth(env),
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
  const res = await fetch(tossBase(env) + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  return { ok: res.ok, status: res.status, body: parsed };
}

/** 결제 승인 — POST /v1/payments/confirm { paymentKey, orderId, amount } */
export async function tossConfirmPayment(env: Env, input: { paymentKey: string; orderNo: string; amount: number }): Promise<TossResult> {
  return tossFetch(
    env,
    'POST',
    '/v1/payments/confirm',
    { paymentKey: input.paymentKey, orderId: input.orderNo, amount: input.amount },
    `confirm-${input.orderNo}`,
  );
}

/** 결제 조회 — 웹훅이 진짜인지 토스에 다시 물어 확인한다 (웹훅 본문만 믿지 않는다) */
export async function tossGetPayment(env: Env, paymentKey: string): Promise<TossResult> {
  return tossFetch(env, 'GET', `/v1/payments/${encodeURIComponent(paymentKey)}`);
}

/** 결제 취소 — POST /v1/payments/{paymentKey}/cancel { cancelReason } */
export async function tossCancelPayment(env: Env, paymentKey: string, cancelReason: string): Promise<TossResult> {
  return tossFetch(
    env,
    'POST',
    `/v1/payments/${encodeURIComponent(paymentKey)}/cancel`,
    { cancelReason: cancelReason.slice(0, 200) || '관리자 취소' },
    `cancel-${paymentKey}-${Date.now()}`,
  );
}

/* ───────────── 주문 접수 알림 메일 (Resend) ───────────── */

export const SHOP_ADMIN_EMAIL_DEFAULT = 'laimadmin@gmail.com';

export interface OrderNotifyInput {
  orderNo: string;
  customerName: string;
  phone: string;
  companyName: string;
  siteAddress: string;
  memo: string;
  subtotalKrw: number;
  itemCount: number;
  items: Array<{ name: string; optionsText?: string; qty: number; lineRefPriceKrw?: number }>;
}

export function shopAdminEmail(env: Env): string {
  return String(env.SHOP_ADMIN_EMAIL || '').trim() || SHOP_ADMIN_EMAIL_DEFAULT;
}

function buildOrderMail(input: OrderNotifyInput): { subject: string; text: string } {
  const lines = input.items.map(
    (it) => `· ${it.name}${it.optionsText ? ` [${it.optionsText}]` : ''} × ${it.qty}${it.lineRefPriceKrw ? ` = ${Number(it.lineRefPriceKrw).toLocaleString('ko-KR')}원` : ''}`,
  );
  const text = [
    `새 자재 주문/견적 요청이 접수됐어요.`,
    ``,
    `주문번호: ${input.orderNo}`,
    `고객: ${input.customerName}${input.companyName ? ` (${input.companyName})` : ''} · ${input.phone}`,
    input.siteAddress ? `현장 주소: ${input.siteAddress}` : '',
    ``,
    `품목 (${input.itemCount}개):`,
    ...lines,
    ``,
    `합계: ${Number(input.subtotalKrw).toLocaleString('ko-KR')}원`,
    input.memo ? `메모: ${input.memo}` : '',
    ``,
    `운영 콘솔 → 자재 주문: https://laim.co.kr/ops-k9m2/`,
  ]
    .filter((l) => l !== '')
    .join('\n');
  return { subject: `[라임 자재 주문] ${input.orderNo} · ${input.customerName} · ${Number(input.subtotalKrw).toLocaleString('ko-KR')}원`, text };
}

/**
 * 주문 접수 알림 — Resend 로 관리자(laimadmin@gmail.com)에게 메일 한 통.
 *  · 키(RESEND_API_KEY)가 없으면 아무것도 보내지 않고 { sent:false, reason:'not_configured' } — 주문 접수는 막지 않는다.
 *  · 어떤 실패도 던지지 않는다.
 */
export async function notifyShopOrder(env: Env, input: OrderNotifyInput): Promise<{ sent: boolean; reason: string }> {
  const key = String(env.RESEND_API_KEY || '').trim();
  if (!key) return { sent: false, reason: 'not_configured' };
  try {
    const { subject, text } = buildOrderMail(input);
    const from = String(env.SHOP_EMAIL_FROM || '').trim() || 'LAIM Shop <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [shopAdminEmail(env)], subject, text }),
    });
    if (!res.ok) return { sent: false, reason: `resend_${res.status}` };
    return { sent: true, reason: 'ok' };
  } catch {
    return { sent: false, reason: 'network_error' };
  }
}

/* ───────────── 고객 주문 취소 · 반품/교환 요청 알림 (Resend · 키 없으면 건너뜀) ───────────── */

export interface ClaimNotifyInput {
  orderNo: string;
  kind: 'cancel' | 'return' | 'exchange' | string;
  /** 메일에 찍히는 이름 — '주문 취소' · '취소 요청' · '반품 요청' · '교환 요청' */
  kindLabel: string;
  customerName: string;
  phone: string;
  reason: string;
  detail?: string;
  subtotalKrw?: number;
}

function buildClaimMail(input: ClaimNotifyInput): { subject: string; text: string } {
  const text = [
    `고객이 ‘${input.kindLabel}’을 남겼어요.`,
    ``,
    `주문번호: ${input.orderNo}`,
    `고객: ${input.customerName} · ${input.phone}`,
    input.subtotalKrw ? `합계: ${Number(input.subtotalKrw).toLocaleString('ko-KR')}원` : '',
    input.reason ? `사유: ${input.reason}` : '',
    input.detail ? `상세: ${input.detail}` : '',
    ``,
    `운영 콘솔 → 자재 주문: https://laim.co.kr/ops-k9m2/`,
  ]
    .filter((l) => l !== '')
    .join('\n');
  return { subject: `[라임 자재 주문] ${input.orderNo} · ${input.kindLabel} · ${input.customerName}`, text };
}

/** 취소·반품·교환 요청 알림 — 실패해도 요청 접수·취소는 막지 않는다 */
export async function notifyShopClaim(env: Env, input: ClaimNotifyInput): Promise<{ sent: boolean; reason: string }> {
  const key = String(env.RESEND_API_KEY || '').trim();
  if (!key) return { sent: false, reason: 'not_configured' };
  try {
    const { subject, text } = buildClaimMail(input);
    const from = String(env.SHOP_EMAIL_FROM || '').trim() || 'LAIM Shop <onboarding@resend.dev>';
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [shopAdminEmail(env)], subject, text }),
    });
    if (!res.ok) return { sent: false, reason: `resend_${res.status}` };
    return { sent: true, reason: 'ok' };
  } catch {
    return { sent: false, reason: 'network_error' };
  }
}


/* ───────────── 결제 결과를 주문에 반영 (승인 · 웹훅 공용) ───────────── */

async function logOrderEvent(
  db: D1Database,
  orderNo: string,
  fromStatus: string,
  toStatus: string,
  reason: string,
  actorName: string,
  now: number,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO shop_order_events (order_no, from_status, to_status, reason, admin_id, admin_name, created_at)
       VALUES (?, ?, ?, ?, '', ?, ?)`,
    )
    .bind(orderNo, fromStatus, toStatus, reason.slice(0, 200), actorName, now)
    .run();
}

/**
 * 결제 승인(또는 토스 조회 DONE) → 주문에 반영.
 *  · 입금 확인 전 상태(접수·확인·입금 대기)면 상태를 paid 로 올린다. 이미 paid 이상이면 상태는 두고 결제 정보만 채운다.
 *  · 완료·취소된 주문은 건드리지 않는다(false).
 */
export async function markShopOrderPaid(
  db: D1Database,
  orderNo: string,
  info: { paymentKey: string; amount: number; method: string; note: string; actorName: string },
  now = Date.now(),
): Promise<{ ok: boolean; status: string; reason: string }> {
  await ensureShopSchema(db);
  const row = await db.prepare('SELECT * FROM shop_orders WHERE order_no = ?').bind(orderNo).first<ShopOrderRow>();
  if (!row) return { ok: false, status: '', reason: 'not_found' };
  const current = isShopOrderStatus(row.status) ? row.status : 'requested';
  if (current === 'completed' || current === 'cancelled') return { ok: false, status: current, reason: 'closed' };
  const next = current === 'requested' || current === 'confirmed' || current === 'awaiting_payment' ? 'paid' : current;
  await db
    .prepare(
      `UPDATE shop_orders
          SET payment_status = 'paid', payment_key = ?, payment_amount = ?, payment_method = ?, paid_at = COALESCE(NULLIF(paid_at, 0), ?),
              status = ?, status_updated_at = ?, status_reason = ?
        WHERE order_no = ?`,
    )
    .bind(info.paymentKey.slice(0, 200), Math.max(0, Math.round(info.amount)), info.method.slice(0, 40), now, next, now, info.note.slice(0, 200), orderNo)
    .run();
  if (next !== current) await logOrderEvent(db, orderNo, current, next, info.note, info.actorName, now);
  return { ok: true, status: next, reason: 'paid' };
}

/**
 * 결제 취소(전액) → 주문 취소 · 부분 취소 → payment_status 만 표시.
 *  · 완료된 주문은 취소로 내리지 않는다(결제 상태만 남긴다).
 */
export async function markShopOrderPaymentCanceled(
  db: D1Database,
  orderNo: string,
  info: { reason: string; partial: boolean; actorName: string },
  now = Date.now(),
): Promise<{ ok: boolean; status: string; reason: string }> {
  await ensureShopSchema(db);
  const row = await db.prepare('SELECT * FROM shop_orders WHERE order_no = ?').bind(orderNo).first<ShopOrderRow>();
  if (!row) return { ok: false, status: '', reason: 'not_found' };
  const current = isShopOrderStatus(row.status) ? row.status : 'requested';
  if (info.partial) {
    await db.prepare("UPDATE shop_orders SET payment_status = 'partial_canceled' WHERE order_no = ?").bind(orderNo).run();
    return { ok: true, status: current, reason: 'partial_canceled' };
  }
  const next = current === 'completed' ? current : 'cancelled';
  await db
    .prepare(
      `UPDATE shop_orders SET payment_status = 'canceled', status = ?, status_updated_at = ?, status_reason = ? WHERE order_no = ?`,
    )
    .bind(next, now, info.reason.slice(0, 200), orderNo)
    .run();
  if (next !== current) await logOrderEvent(db, orderNo, current, next, info.reason, info.actorName, now);
  return { ok: true, status: next, reason: 'canceled' };
}
