/**
 * /api/admin/shop-orders/:orderNo — 자재 편집샵 주문 상세 · 상태 변경 (관리자 전용, 2027-01-02)
 *
 *  · GET    : 주문 한 건 + 상태 변경 기록(events) + 취소·반품·교환 요청(claims)
 *  · PATCH  : body { status, reason? }
 *      - 흐름: requested(접수) → confirmed(확인) → awaiting_payment(입금 대기) → paid(입금 확인) → ordered(발주) → completed(완료)
 *              어느 단계에서든 cancelled(취소). 완료·취소는 끝(더 바꿀 수 없다).
 *      - 바꿀 수 없는 상태(건너뛰기·되돌리기)는 409 invalid_transition.
 *      - 바뀐 시각(status_updated_at) · 사유(status_reason) 를 남기고 shop_order_events 에 한 줄 쌓는다.
 *      - 입금 확인(paid)은 PG 가 없어 관리자가 수동으로 체크한다 — 실제 결제 승인과 별개.
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { ApiError, badRequest, conflict, json, notFound, readJson } from '../../../_lib/http';
import {
  SHOP_ORDER_STATUS_META,
  ensureShopSchema,
  isShopOrderNo,
  isShopOrderStatus,
  shopOrderNextStatuses,
  toAdminShopOrder,
  toShopClaim,
  toShopClaimSummary,
  type ShopClaimRow,
  type ShopOrderEventRow,
  type ShopOrderRow,
} from '../../../_lib/shop';
import { shopPgStatus, tossCancelPayment } from '../../../_lib/shopPayments';
import type { PagesContext } from '../../../_lib/types';

const SELECT_COLS = `order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
  items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
  status_updated_at, status_reason, payment_status, payment_key, payment_amount, payment_method, paid_at`;

async function loadOrder(db: PagesContext['env']['DB'], orderNo: string): Promise<ShopOrderRow | null> {
  return db.prepare(`SELECT ${SELECT_COLS} FROM shop_orders WHERE order_no = ?`).bind(orderNo).first<ShopOrderRow>();
}

async function loadEvents(db: PagesContext['env']['DB'], orderNo: string) {
  const res = await db
    .prepare(
      `SELECT id, order_no, from_status, to_status, reason, admin_id, admin_name, created_at
         FROM shop_order_events WHERE order_no = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
    )
    .bind(orderNo)
    .all<ShopOrderEventRow>();
  return (res.results ?? []).map((e) => ({
    id: Number(e.id) || 0,
    fromStatus: String(e.from_status || ''),
    toStatus: String(e.to_status || ''),
    reason: String(e.reason || ''),
    adminName: String(e.admin_name || ''),
    createdAt: Number(e.created_at) || 0,
  }));
}

function normalizeOrderNo(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}

/** 그 주문의 취소·반품·교환 요청 — 최신순 */
async function loadClaimRows(db: PagesContext['env']['DB'], orderNo: string): Promise<ShopClaimRow[]> {
  const res = await db
    .prepare(
      `SELECT id, order_no, kind, reason, detail, status, admin_note, created_at, updated_at
         FROM shop_order_claims WHERE order_no = ? ORDER BY created_at DESC, id DESC LIMIT 100`,
    )
    .bind(orderNo)
    .all<ShopClaimRow>();
  return res.results ?? [];
}

/** 주문 DTO + 최신 요청 · 접수 중 요청 수 */
function withClaimInfo(order: ReturnType<typeof toAdminShopOrder> | null, rows: ShopClaimRow[]) {
  if (!order) return null;
  const latest = rows[0] ?? null;
  return {
    ...order,
    claim: latest ? toShopClaimSummary(latest) : null,
    claimsOpen: rows.filter((c) => c.status === 'requested').length,
  };
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  const orderNo = normalizeOrderNo(params?.id);
  if (!isShopOrderNo(orderNo)) throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)');
  const row = await loadOrder(env.DB, orderNo);
  if (!row) throw notFound('주문을 찾을 수 없어요.');
  const claims = await loadClaimRows(env.DB, orderNo);
  return json({
    ok: true,
    order: withClaimInfo(toAdminShopOrder(row), claims),
    events: await loadEvents(env.DB, orderNo),
    claims: claims.map(toShopClaim),
  });
};

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  const orderNo = normalizeOrderNo(params?.id);
  if (!isShopOrderNo(orderNo)) throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)');
  const row = await loadOrder(env.DB, orderNo);
  if (!row) throw notFound('주문을 찾을 수 없어요.');

  const body = await readJson(request);
  const next = body.status;
  if (!isShopOrderStatus(next)) {
    throw badRequest('바꿀 상태 값이 올바르지 않아요.', { status: 'invalid' });
  }
  const reasonRaw = String(body.reason ?? '').replace(/\r\n/g, '\n').trim();
  if (reasonRaw.length > 200) {
    throw badRequest('변경 사유는 200자 이하로 입력해 주세요.', { reason: 'too_long' });
  }
  const reason = reasonRaw.slice(0, 200);

  const current = isShopOrderStatus(row.status) ? row.status : 'requested';
  if (next === row.status) {
    throw conflict('이미 같은 상태예요.', 'same_status');
  }
  const allowed = shopOrderNextStatuses(current);
  if (!allowed.includes(next)) {
    const now = SHOP_ORDER_STATUS_META[current].adminLabel;
    const to = SHOP_ORDER_STATUS_META[next].adminLabel;
    const hint = allowed.length ? allowed.map((s) => SHOP_ORDER_STATUS_META[s].adminLabel).join(' · ') : '없음 (마지막 상태)';
    throw conflict(`‘${now}’에서 ‘${to}’(으)로는 바로 바꿀 수 없어요. 바꿀 수 있는 상태: ${hint}`, 'invalid_transition');
  }

  // 토스페이먼츠로 결제(입금 확인)된 주문을 취소하면 결제 취소도 토스에 요청한다 — PG 가 꺼져 있으면 건너뛴다(수동 취소)
  let cancelNote = reason;
  if (next === 'cancelled' && String(row.payment_status || '') === 'paid' && row.payment_key && shopPgStatus(env).enabled) {
    const cancelRes = await tossCancelPayment(env, row.payment_key, reason || '관리자 주문 취소');
    if (!cancelRes.ok) {
      const msg = String((cancelRes.body as { message?: string }).message || '결제 취소에 실패했어요.');
      throw new ApiError(502, 'payment_cancel_failed', `토스페이먼츠 결제 취소에 실패했어요: ${msg}`);
    }
    cancelNote = `${reason ? reason + ' · ' : ''}토스페이먼츠 결제 취소됨`;
  }

  const now = Date.now();
  await env.DB.prepare(
    `UPDATE shop_orders SET status = ?, status_updated_at = ?, status_reason = ?,
              payment_status = CASE WHEN ? = 'cancelled' AND payment_status = 'paid' THEN 'canceled' ELSE payment_status END
       WHERE order_no = ?`,
  )
    .bind(next, now, cancelNote, next, orderNo)
    .run();
  await env.DB.prepare(
    `INSERT INTO shop_order_events (order_no, from_status, to_status, reason, admin_id, admin_name, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(orderNo, current, next, cancelNote, admin.id, admin.name ?? '', now)
    .run();
  await logAdminAction(env.DB, admin, {
    action: 'shop_order.status',
    targetType: 'shop_order',
    targetId: orderNo,
    detail: `${current} → ${next}${reason ? ` (${reason})` : ''}`,
  });

  const updated = await loadOrder(env.DB, orderNo);
  const claims = await loadClaimRows(env.DB, orderNo);
  return json({
    ok: true,
    order: withClaimInfo(updated ? toAdminShopOrder(updated) : null, claims),
    events: await loadEvents(env.DB, orderNo),
    claims: claims.map(toShopClaim),
  });
};
