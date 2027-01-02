/**
 * /api/admin/shop-claims/:id — 고객이 접수한 취소·반품·교환 요청 처리 (관리자 전용, 2027-01-02 · 0042)
 *
 *  · PATCH body { status: 'approved' | 'rejected' | 'completed', adminNote? }
 *      - 처리 흐름: requested(접수) → approved(승인) / rejected(거절) · approved → completed(처리 완료)
 *        그 밖의 전이는 409 invalid_transition · 이미 같은 상태면 409 same_status.
 *      - kind='cancel' 요청을 승인하면 주문도 cancelled 로 내린다(입금 확인·발주 상태일 때):
 *          · 토스페이먼츠로 결제된 주문(payment_status='paid' + payment_key + PG 켜짐)이면 토스 결제 취소도 요청한다(실패 시 502 payment_cancel_failed)
 *          · shop_orders(status·status_updated_at·status_reason) · shop_order_events · admin_logs 기록
 *      - 반품·교환 승인은 요청 상태만 바꾼다(주문 상태는 그대로 — 환불·재발송은 별도 처리).
 *      - adminNote 는 300자 이하 · 비우면 새 메모를 지운다(보낸 적 없으면 그대로).
 *  · 응답 200: { ok:true, claim, order, claims, events }
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { ApiError, badRequest, conflict, json, notFound, readJson } from '../../../_lib/http';
import {
  SHOP_CLAIM_LIMITS,
  SHOP_CLAIM_STATUS_ADMIN_LABEL,
  ensureShopSchema,
  isShopClaimStatus,
  isShopOrderStatus,
  shopClaimKindLabel,
  shopClaimNextStatuses,
  toAdminShopOrder,
  toShopClaim,
  toShopClaimSummary,
  type ShopClaimRow,
  type ShopOrderEventRow,
  type ShopOrderRow,
  type ShopClaimStatus,
} from '../../../_lib/shop';
import { shopPgStatus, tossCancelPayment } from '../../../_lib/shopPayments';
import type { PagesContext } from '../../../_lib/types';

const SELECT_ORDER_COLS = `order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
  items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
  status_updated_at, status_reason, payment_status, payment_key, payment_amount, payment_method, paid_at,
  shipping_fee, total_krw, tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage,
  carrier, tracking_no, shipped_at`;

const CLAIM_COLS = `id, order_no, kind, reason, detail, status, admin_note, created_at, updated_at`;

async function loadOrder(db: PagesContext['env']['DB'], orderNo: string): Promise<ShopOrderRow | null> {
  return db.prepare(`SELECT ${SELECT_ORDER_COLS} FROM shop_orders WHERE order_no = ?`).bind(orderNo).first<ShopOrderRow>();
}

async function loadClaims(db: PagesContext['env']['DB'], orderNo: string): Promise<ShopClaimRow[]> {
  const res = await db
    .prepare(`SELECT ${CLAIM_COLS} FROM shop_order_claims WHERE order_no = ? ORDER BY created_at DESC, id DESC LIMIT 100`)
    .bind(orderNo)
    .all<ShopClaimRow>();
  return res.results ?? [];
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

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);

  const id = Number(String(params?.id ?? '').replace(/[^0-9]/g, ''));
  if (!Number.isInteger(id) || id < 1) {
    throw badRequest('요청 번호가 올바르지 않아요.');
  }
  const claim = await env.DB.prepare(`SELECT ${CLAIM_COLS} FROM shop_order_claims WHERE id = ?`)
    .bind(id)
    .first<ShopClaimRow>();
  if (!claim) throw notFound('요청을 찾을 수 없어요.');

  const body = await readJson(request);
  const next = body.status;
  if (next !== 'approved' && next !== 'rejected' && next !== 'completed') {
    throw badRequest('바꿀 상태는 approved(승인) · rejected(거절) · completed(완료) 중 하나예요.', { status: 'invalid' });
  }
  const target = next as ShopClaimStatus;
  const noteRaw = body.adminNote;
  if (noteRaw !== undefined && typeof noteRaw !== 'string') {
    throw badRequest('관리자 메모는 글자여야 해요.', { adminNote: 'invalid' });
  }
  const noteTrimmed = noteRaw === undefined ? undefined : noteRaw.replace(/\r\n/g, '\n').trim();
  if (noteTrimmed !== undefined && noteTrimmed.length > SHOP_CLAIM_LIMITS.adminNoteMax) {
    throw badRequest(`관리자 메모는 ${SHOP_CLAIM_LIMITS.adminNoteMax}자 이하로 입력해 주세요.`, { adminNote: 'too_long' });
  }

  const current = (isShopClaimStatus(claim.status) ? claim.status : 'requested') as ShopClaimStatus;
  if (target === current) {
    throw conflict('이미 같은 상태예요.', 'same_status');
  }
  const allowed = shopClaimNextStatuses(current);
  if (!allowed.includes(target)) {
    const hint = allowed.length ? allowed.map((s) => SHOP_CLAIM_STATUS_ADMIN_LABEL[s]).join(' · ') : '없음 (마지막 상태)';
    throw conflict(
      `‘${SHOP_CLAIM_STATUS_ADMIN_LABEL[current]}’에서 ‘${SHOP_CLAIM_STATUS_ADMIN_LABEL[target]}’(으)로는 바꿀 수 없어요. 바꿀 수 있는 상태: ${hint}`,
      'invalid_transition',
    );
  }

  const now = Date.now();
  const kindLabel = shopClaimKindLabel(claim.kind);
  const adminNote = noteTrimmed !== undefined ? noteTrimmed.slice(0, SHOP_CLAIM_LIMITS.adminNoteMax) : String(claim.admin_note || '');

  // 취소 요청 승인 → 주문도 cancelled 로 (입금 확인·발주 상태일 때만 · 이미 취소면 그대로)
  let order = await loadOrder(env.DB, claim.order_no);
  if (target === 'approved' && claim.kind === 'cancel' && order) {
    const orderStatus = isShopOrderStatus(order.status) ? order.status : 'requested';
    if (orderStatus === 'paid' || orderStatus === 'ordered') {
      let cancelNote = `취소 요청 승인 · ${claim.reason || '고객 요청'}${adminNote ? ` · ${adminNote}` : ''}`.slice(0, 200);
      if (String(order.payment_status || '') === 'paid' && order.payment_key && shopPgStatus(env).enabled) {
        const cancelRes = await tossCancelPayment(env, order.payment_key, `고객 취소 요청 승인: ${claim.reason || ''}`.trim());
        if (!cancelRes.ok) {
          const msg = String((cancelRes.body as { message?: string }).message || '결제 취소에 실패했어요.');
          throw new ApiError(502, 'payment_cancel_failed', `토스페이먼츠 결제 취소에 실패했어요: ${msg}`);
        }
        cancelNote = `${cancelNote} · 토스페이먼츠 결제 취소됨`.slice(0, 200);
      }
      await env.DB.prepare(
        `UPDATE shop_orders SET status = 'cancelled', status_updated_at = ?, status_reason = ?,
                  payment_status = CASE WHEN payment_status = 'paid' THEN 'canceled' ELSE payment_status END
           WHERE order_no = ?`,
      )
        .bind(now, cancelNote, order.order_no)
        .run();
      await env.DB.prepare(
        `INSERT INTO shop_order_events (order_no, from_status, to_status, reason, admin_id, admin_name, created_at)
         VALUES (?, ?, 'cancelled', ?, ?, ?, ?)`,
      )
        .bind(order.order_no, orderStatus, cancelNote, admin.id, admin.name ?? '', now)
        .run();
      order = await loadOrder(env.DB, claim.order_no);
    }
  }

  await env.DB.prepare('UPDATE shop_order_claims SET status = ?, admin_note = ?, updated_at = ? WHERE id = ?')
    .bind(target, adminNote, now, id)
    .run();

  await logAdminAction(env.DB, admin, {
    action: 'shop_claim.status',
    targetType: 'shop_order',
    targetId: claim.order_no,
    detail: `${kindLabel} #${id} ${current} → ${target}${adminNote ? ` (${adminNote})` : ''}`,
  });

  const claims = await loadClaims(env.DB, claim.order_no);
  const updated = claims.find((c) => Number(c.id) === id) ?? null;
  const orderDto = order
    ? {
        ...toAdminShopOrder(order),
        claim: claims[0] ? toShopClaimSummary(claims[0]) : null,
        claimsOpen: claims.filter((c) => c.status === 'requested').length,
      }
    : null;

  return json({
    ok: true,
    claim: updated ? toShopClaim(updated) : null,
    order: orderDto,
    claims: claims.map(toShopClaim),
    events: await loadEvents(env.DB, claim.order_no),
  });
};
