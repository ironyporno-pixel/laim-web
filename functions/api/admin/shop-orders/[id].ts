/**
 * /api/admin/shop-orders/:orderNo — 자재 편집샵 주문 상세 · 상태 변경 (관리자 전용, 2027-01-02)
 *
 *  · GET    : 주문 한 건 + 상태 변경 기록(events) + 취소·반품·교환 요청(claims)
 *  · PATCH  : body { status, reason? } 또는 { carrier, trackingNo } (배송 정보만 저장 — 2027-01-02 · 0043)
 *      - 배송 정보 저장: 택배사 목록 중 하나 + 송장번호(직배송은 생략 가능). 둘 다 비우면 지운다.
 *        발주 완료(ordered) 주문에 송장번호를 저장하면 상태도 shipping(배송 중)으로 넘어간다(이벤트 기록).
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
  normalizeShopTrackingNo,
  shopCarrierName,
  shopOrderNextStatuses,
  shopOrderStatusLabel,
  shopTrackingUrl,
  toAdminShopOrder,
  validateShopShippingInput,
  toShopClaim,
  toShopClaimSummary,
  type ShopClaimRow,
  type ShopOrderEventRow,
  type ShopOrderRow,
} from '../../../_lib/shop';
import { shopPgStatus, tossCancelPayment } from '../../../_lib/shopPayments';
import { queueShopAlimtalk, sendShopAlimtalk } from '../../../_lib/shopAlimtalk';
import type { PagesContext } from '../../../_lib/types';

const SELECT_COLS = `order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
  items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
  status_updated_at, status_reason, payment_status, payment_key, payment_amount, payment_method, paid_at,
  shipping_fee, total_krw, tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage,
  carrier, tracking_no, shipped_at`;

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

export const onRequestPatch = async ({ request, env, params, waitUntil }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  const orderNo = normalizeOrderNo(params?.id);
  if (!isShopOrderNo(orderNo)) throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)');
  const row = await loadOrder(env.DB, orderNo);
  if (!row) throw notFound('주문을 찾을 수 없어요.');

  const body = await readJson(request);

  // 배송 정보(택배사 · 송장번호)만 저장하는 요청 — status 가 없고 carrier/trackingNo 가 있으면 이 길로
  if (body.status === undefined && (body.carrier !== undefined || body.trackingNo !== undefined)) {
    const ship = validateShopShippingInput(body);
    if (!ship.ok) throw badRequest(ship.error, { [ship.field]: ship.error });
    const now = Date.now();
    const current = isShopOrderStatus(row.status) ? row.status : 'requested';
    const { carrier, trackingNo } = ship.value;
    await env.DB.prepare(
      `UPDATE shop_orders SET carrier = ?, tracking_no = ?,
                shipped_at = CASE WHEN ? <> '' AND shipped_at = 0 THEN ? ELSE shipped_at END
         WHERE order_no = ?`,
    )
      .bind(carrier, trackingNo, trackingNo, now, orderNo)
      .run();
    // 발주 완료 주문에 송장번호를 넣으면 배송 중(shipping)으로 넘긴다
    if (current === 'ordered' && carrier && trackingNo) {
      const shipReason = '송장 등록 · 배송 시작';
      await env.DB.prepare("UPDATE shop_orders SET status = 'shipping', status_updated_at = ?, status_reason = ? WHERE order_no = ?")
        .bind(now, shipReason, orderNo)
        .run();
      await env.DB.prepare(
        `INSERT INTO shop_order_events (order_no, from_status, to_status, reason, admin_id, admin_name, created_at)
         VALUES (?, 'ordered', 'shipping', ?, ?, ?, ?)`,
      )
        .bind(orderNo, shipReason, admin.id, admin.name ?? '', now)
        .run();
    }
    await logAdminAction(env.DB, admin, {
      action: 'shop_order.shipping',
      targetType: 'shop_order',
      targetId: orderNo,
      detail: carrier ? `${carrier} ${trackingNo || '(직배송)'}`.trim() : '배송 정보 지움',
    });
    if (current === 'ordered' && carrier && trackingNo) {
      // 배송 시작 알림톡 (키·템플릿 없으면 조용히 건너뜀 · 3차)
      queueShopAlimtalk(
        waitUntil,
        sendShopAlimtalk(env, {
          kind: 'shipping',
          orderNo,
          phone: String(row.phone || ''),
          customerName: String(row.customer_name || ''),
          variables: { carrierName: shopCarrierName(carrier), trackingNo },
        }),
      );
    }
    const updated = await loadOrder(env.DB, orderNo);
    const claims = await loadClaimRows(env.DB, orderNo);
    return json({
      ok: true,
      order: withClaimInfo(updated ? toAdminShopOrder(updated) : null, claims),
      events: await loadEvents(env.DB, orderNo),
      claims: claims.map(toShopClaim),
    });
  }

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
  // 입금 확인·배송 시작 알림톡 (키·템플릿 없으면 조용히 건너뜀 · 3차)
  if (next === 'paid' || next === 'shipping') {
    queueShopAlimtalk(
      waitUntil,
      sendShopAlimtalk(env, {
        kind: next === 'paid' ? 'paid' : 'shipping',
        orderNo,
        phone: String(row.phone || ''),
        customerName: String(row.customer_name || ''),
        variables:
          next === 'shipping'
            ? { carrierName: shopCarrierName(row.carrier), trackingNo: normalizeShopTrackingNo(row.tracking_no) }
            : {},
      }),
    );
  }

  const updated = await loadOrder(env.DB, orderNo);
  const claims = await loadClaimRows(env.DB, orderNo);
  return json({
    ok: true,
    order: withClaimInfo(updated ? toAdminShopOrder(updated) : null, claims),
    events: await loadEvents(env.DB, orderNo),
    claims: claims.map(toShopClaim),
  });
};
