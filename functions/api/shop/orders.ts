/**
 * /api/shop/orders — 라임 자재 편집샵 주문/견적 요청 (2027-01-02)
 *
 *  · POST: 주문/견적 요청 접수 — 본문 { items:[{sku,qty}], customerName, phone, email?, companyName?, siteAddress?, memo?,
 *          receipt?:{ type:'none'|'tax_invoice'|'cash_receipt', bizNo?, bizName?, email?, cashIdentify?, cashUsage? } }
 *          합계는 서버가 카탈로그 참고가 + 배송비 설정(shop_settings)으로 다시 계산한다(클라이언트 합계·배송비 불신). 실제 결제 없음.
 *          품절(isSoldOut) 상품이 있으면 400 items. 증빙 입력이 틀리면 400 receipt.
 *          반환 201: { ok:true, orderNo:'LM-YYYYMMDD-XXXX', createdAt, status, statusLabel, shippingFeeKrw, totalKrw, summary:{...} }
 *          같은 IP 해시에서 한 시간 20건까지(초과 429 rate_limited).
 *  · GET ?orderNo=LM-…(&phone=…): 주문번호로 요약 조회(앱 '내 주문' 새로고침·다른 기기 주문 조회용) —
 *          연락처·주소·메모는 내보내지 않는다. phone 을 주면 주문 연락처와 맞을 때만 200(아니면 403 phone_mismatch).
 *          요약에 배송비·총 결제 금액 · 택배사/송장번호/배송조회 링크 · 최신 요청(claim)을 담는다.
 *          같은 IP 해시에서 10분 30회까지(초과 429 lookup_rate_limited).
 */

import { sha256Hex } from '../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import { clientIp } from '../../_lib/quote-admin';
import {
  SHOP_ORDER_LIMITS,
  SHOP_ORDER_STATUS,
  SHOP_ORDER_STATUS_LABEL,
  ensureShopSchema,
  getShopSettings,
  isShopOrderNo,
  loadShopCatalog,
  makeShopOrderNo,
  priceShopOrder,
  shopPhoneMatches,
  toShopOrderSummary,
  validateShopOrder,
  validateShopReceipt,
  type ShopClaimRow,
  type ShopOrderRow,
} from '../../_lib/shop';
import { queueShopAlimtalk, sendShopAlimtalk } from '../../_lib/shopAlimtalk';
import { notifyShopOrder } from '../../_lib/shopPayments';
import type { PagesContext } from '../../_lib/types';

/* ── 주문번호 조회 레이트 리밋 (격리 프로세스 메모리 · 10분 창) ── */
const lookupBuckets = new Map<string, number[]>();
const LOOKUP_WINDOW_MS = 10 * 60_000;
const LOOKUP_MAX_KEYS = 500;

function lookupRateLimited(ipHash: string, now: number): boolean {
  const cutoff = now - LOOKUP_WINDOW_MS;
  const hits = (lookupBuckets.get(ipHash) ?? []).filter((t) => t > cutoff);
  if (hits.length >= SHOP_ORDER_LIMITS.maxLookupsPer10Min) {
    lookupBuckets.set(ipHash, hits);
    return true;
  }
  hits.push(now);
  lookupBuckets.set(ipHash, hits);
  if (lookupBuckets.size > LOOKUP_MAX_KEYS) {
    const first = lookupBuckets.keys().next().value;
    if (first !== undefined && first !== ipHash) lookupBuckets.delete(first);
  }
  return false;
}

const isUniqueConflict = (err: unknown): boolean => {
  const msg = err instanceof Error ? `${err.message} ${(err as { cause?: unknown }).cause ?? ''}` : String(err);
  return /UNIQUE|PRIMARY KEY|constraint/i.test(msg);
};

export const onRequestPost = async (ctx: PagesContext): Promise<Response> => {
  const { request, env } = ctx;
  const raw = await readJson(request);
  // 카탈로그는 D1 shop_products (관리자 등록·수정이 바로 반영) — 표가 없으면 코드 카탈로그
  const catalog = await loadShopCatalog(env.DB);
  const checked = validateShopOrder(raw, catalog);
  if (!checked.ok) {
    throw badRequest(checked.error, { [checked.field]: checked.error });
  }
  const input = checked.value;
  // 증빙(세금계산서 · 현금영수증) — 없거나 none 이면 신청 안 함
  const receiptChecked = validateShopReceipt(raw.receipt);
  if (!receiptChecked.ok) {
    throw badRequest(receiptChecked.error, { [receiptChecked.field]: receiptChecked.error });
  }
  const receipt = receiptChecked.value;
  // 배송비 설정(관리자 콘솔) — 상품 금액 + 배송비 = 최종 결제 금액(서버가 다시 계산 · 기준 이상 무료)
  const settings = await getShopSettings(env.DB);
  const pricing = priceShopOrder(input.items, catalog, {
    shippingFeeKrw: settings.shippingFeeKrw,
    freeShippingThresholdKrw: settings.freeShippingThresholdKrw,
  });

  await ensureShopSchema(env.DB);
  const now = Date.now();
  const ipHash = (await sha256Hex('shop-order:' + clientIp(request))).slice(0, 24);

  // 남용 방지 — 같은 IP 해시에서 한 시간 20건까지
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS c FROM shop_orders WHERE ip_hash = ? AND created_at > ?',
  )
    .bind(ipHash, now - 3600_000)
    .first<{ c: number }>();
  if (countRow && Number(countRow.c) >= SHOP_ORDER_LIMITS.maxOrdersPerHour) {
    throw new ApiError(429, 'rate_limited', '짧은 시간에 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  const itemsJson = JSON.stringify(pricing.lines);
  let orderNo = '';
  let inserted = false;
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
    orderNo = makeShopOrderNo(now);
    try {
      await env.DB.prepare(
        `INSERT INTO shop_orders
           (order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
            items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
            shipping_fee, total_krw, tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
        .bind(
          orderNo,
          now,
          SHOP_ORDER_STATUS,
          input.customerName,
          input.phone,
          input.email,
          input.companyName,
          input.siteAddress,
          input.memo,
          itemsJson,
          pricing.itemCount,
          pricing.lineCount,
          pricing.subtotalKrw,
          ipHash,
          pricing.shippingFeeKrw,
          pricing.totalKrw,
          receipt.type,
          receipt.bizNo,
          receipt.bizName,
          receipt.email,
          receipt.cashIdentify,
          receipt.cashUsage,
        )
        .run();
      inserted = true;
    } catch (err) {
      lastErr = err;
      if (!isUniqueConflict(err)) break;
    }
  }
  if (!inserted) {
    console.error('[shop/orders] insert failed:', lastErr);
    throw new ApiError(500, 'order_save_failed', '주문 요청을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  const summary = toShopOrderSummary({
    order_no: orderNo,
    created_at: now,
    status: SHOP_ORDER_STATUS,
    items_json: itemsJson,
    item_count: pricing.itemCount,
    line_count: pricing.lineCount,
    subtotal_krw: pricing.subtotalKrw,
    shipping_fee: pricing.shippingFeeKrw,
    total_krw: pricing.totalKrw,
  });

  // 관리자 메일 알림 (Resend 키가 없으면 건너뜀 · 실패해도 주문 접수는 그대로 — 응답을 막지 않게 waitUntil)
  const notify = notifyShopOrder(env, {
    orderNo,
    customerName: input.customerName,
    phone: input.phone,
    companyName: input.companyName,
    siteAddress: input.siteAddress,
    memo: input.memo,
    subtotalKrw: pricing.totalKrw,
    itemCount: pricing.itemCount,
    items: pricing.lines.map((l) => ({ name: l.name, optionsText: l.optionsText, qty: l.qty, lineRefPriceKrw: l.lineRefPriceKrw })),
  }).catch(() => ({ sent: false, reason: 'error' }));
  try {
    if (typeof ctx.waitUntil === 'function') ctx.waitUntil(notify);
    else void notify;
  } catch {
    /* 무시 */
  }
  // 카카오 알림톡(알리고) — 키·템플릿이 모두 있을 때만 고객에게 발송 (골격 · 없으면 조용히 건너뜀 · 3차)
  queueShopAlimtalk(
    ctx.waitUntil,
    sendShopAlimtalk(env, { kind: 'ordered', orderNo, phone: input.phone, customerName: input.customerName }),
  );

  return json(
    {
      ok: true,
      orderNo,
      createdAt: now,
      status: SHOP_ORDER_STATUS,
      statusLabel: SHOP_ORDER_STATUS_LABEL,
      itemsSubtotalKrw: pricing.itemsSubtotalKrw,
      shippingFeeKrw: pricing.shippingFeeKrw,
      totalKrw: pricing.totalKrw,
      summary,
    },
    201,
  );
};

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const url = new URL(request.url);
  const orderNo = (url.searchParams.get('orderNo') ?? '').trim().toUpperCase();
  if (!isShopOrderNo(orderNo)) {
    throw badRequest('주문번호 형식이 올바르지 않아요. (예: LM-20270102-ABCD)', { orderNo: 'invalid' });
  }
  // 다른 기기 주문 조회 — phone(전체 또는 뒷자리 4자리)을 주면 주문 연락처와 맞을 때만 돌려준다
  const phoneParam = (url.searchParams.get('phone') ?? '').trim();

  const now = Date.now();
  const ipHash = (await sha256Hex('shop-order-lookup:' + clientIp(request))).slice(0, 24);
  if (lookupRateLimited(ipHash, now)) {
    throw new ApiError(429, 'lookup_rate_limited', '조회 요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  }

  await ensureShopSchema(env.DB);
  const row = await env.DB.prepare(
    `SELECT order_no, created_at, status, items_json, item_count, line_count, subtotal_krw,
            shipping_fee, total_krw, carrier, tracking_no, shipped_at, phone
       FROM shop_orders WHERE order_no = ?`,
  )
    .bind(orderNo)
    .first<
      Pick<
        ShopOrderRow,
        | 'order_no'
        | 'created_at'
        | 'status'
        | 'items_json'
        | 'item_count'
        | 'line_count'
        | 'subtotal_krw'
        | 'shipping_fee'
        | 'total_krw'
        | 'carrier'
        | 'tracking_no'
        | 'shipped_at'
        | 'phone'
      >
    >();

  if (!row) {
    throw new ApiError(404, 'not_found', '주문번호에 맞는 요청을 찾을 수 없어요. 번호를 다시 확인해 주세요.');
  }

  // 휴대폰 번호를 함께 보낸 경우(다른 기기에서 내 주문 불러오기) — 다르면 403 (연락처는 응답에 넣지 않는다)
  if (phoneParam && !shopPhoneMatches(row.phone, phoneParam)) {
    throw new ApiError(403, 'phone_mismatch', '휴대폰 번호가 주문 정보와 달라요. 주문하실 때 입력한 번호를 확인해 주세요.');
  }

  // 최신 요청(취소·반품·교환) — 종류·상태·사유·접수시각만 내려준다(개인정보 없음)
  const claim = await env.DB.prepare(
    `SELECT id, order_no, kind, reason, detail, status, admin_note, created_at, updated_at
       FROM shop_order_claims WHERE order_no = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
  )
    .bind(orderNo)
    .first<ShopClaimRow>();

  return json({ ok: true, order: toShopOrderSummary(row, claim) }, 200);
};
