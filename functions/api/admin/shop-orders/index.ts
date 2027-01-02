/**
 * /api/admin/shop-orders — 자재 편집샵 주문/견적 요청 목록 (관리자 전용, 2027-01-02)
 *
 *  · GET ?status=&q=&limit=&offset=
 *      - status: '' 또는 'all' = 전체, 'claims' = 진행 중(접수)인 취소·반품·교환 요청이 있는 주문만,
 *                아니면 SHOP_ORDER_STATUSES 중 하나 (아니면 400)
 *      - q: 주문번호 · 연락처(숫자만) · 고객 이름 · 업체명 부분 검색
 *      - limit 1~100 (기본 30) · offset ≥ 0 (기본 0) — 최신 접수순(created_at DESC)
 *      - 응답: { ok:true, orders:[...], total, limit, offset, hasMore, counts:{all, requested, …, claims}, revenueRule }
 *      - orders 항목은 toAdminShopOrder + claim(최신 취소·반품·교환 요청 요약) + claimsOpen(접수 중인 요청 수)
 *  · 필터와 무관하게 상태별 건수(counts)를 함께 준다 — 관리자 화면 필터 칩에 쓴다.
 *    counts.claims 는 접수 중인 요청이 있는 주문 수(‘취소·반품 요청’ 칩 숫자).
 */

import { requireAdmin } from '../../../_lib/admin';
import { badRequest, json } from '../../../_lib/http';
import {
  SHOP_ORDER_STATUSES,
  SHOP_PRICE_NOTICE,
  SHOP_REVENUE_STATUSES,
  ensureShopSchema,
  isShopOrderStatus,
  summarizeShopSales,
  toAdminShopOrder,
  toShopClaimSummary,
  type ShopClaimRow,
  type ShopOrderRow,
} from '../../../_lib/shop';
import type { PagesContext } from '../../../_lib/types';

const SELECT_COLS = `order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
  items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
  status_updated_at, status_reason, payment_status, payment_key, payment_amount, payment_method, paid_at,
  shipping_fee, total_krw, tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage,
  carrier, tracking_no, shipped_at`;

function likeArg(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureShopSchema(env.DB);

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get('status') ?? '').trim();
  // 'claims' = 접수 중인 취소·반품·교환 요청이 있는 주문만 (상태 필터와 별개)
  const claimsOnly = rawStatus === 'claims';
  const status = rawStatus && rawStatus !== 'all' && !claimsOnly ? rawStatus : '';
  if (status && !isShopOrderStatus(status)) {
    throw badRequest('상태 값이 올바르지 않아요.', { status: 'invalid' });
  }
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 60);
  const limitRaw = Number(url.searchParams.get('limit') ?? '30');
  const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 30, 1), 100);
  const offsetRaw = Number(url.searchParams.get('offset') ?? '0');
  const offset = Math.max(Number.isFinite(offsetRaw) ? Math.floor(offsetRaw) : 0, 0);

  const where: string[] = [];
  const binds: unknown[] = [];
  if (status) {
    where.push('status = ?');
    binds.push(status);
  } else if (claimsOnly) {
    where.push("EXISTS (SELECT 1 FROM shop_order_claims c WHERE c.order_no = shop_orders.order_no AND c.status = 'requested')");
  }
  if (q) {
    const digits = q.replace(/[^0-9]/g, '');
    const like = likeArg(q);
    const likePhone = digits.length >= 3 ? likeArg(digits) : null;
    where.push(
      likePhone
        ? "(order_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR company_name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')"
        : "(order_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR company_name LIKE ? ESCAPE '\\')",
    );
    binds.push(like, like, like);
    if (likePhone) binds.push(likePhone);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shop_orders ${whereSql}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);

  const res = await env.DB.prepare(
    `SELECT ${SELECT_COLS} FROM shop_orders ${whereSql} ORDER BY created_at DESC, order_no DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all<ShopOrderRow>();
  const orders = (res.results ?? []).map(toAdminShopOrder);

  // 목록에 보이는 주문들의 최신 요청(claim) · 접수 중인 요청 수를 한 번에 읽어 붙인다
  const claimMap = new Map<string, ShopClaimRow[]>();
  if (orders.length) {
    const marks = orders.map(() => '?').join(',');
    const cRes = await env.DB.prepare(
      `SELECT id, order_no, kind, reason, detail, status, admin_note, created_at, updated_at
         FROM shop_order_claims WHERE order_no IN (${marks}) ORDER BY created_at DESC, id DESC`,
    )
      .bind(...orders.map((o) => o.orderNo))
      .all<ShopClaimRow>();
    for (const c of cRes.results ?? []) {
      const arr = claimMap.get(c.order_no) ?? [];
      arr.push(c);
      claimMap.set(c.order_no, arr);
    }
  }
  const ordersWithClaims = orders.map((o) => {
    const list = claimMap.get(o.orderNo) ?? [];
    const latest = list[0] ?? null;
    return {
      ...o,
      claim: latest ? toShopClaimSummary(latest) : null,
      claimsOpen: list.filter((c) => c.status === 'requested').length,
    };
  });

  // 상태별 건수 (검색어 q 는 적용, 상태 필터는 빼고 — 필터 칩 숫자)
  const countWhere: string[] = [];
  const countBinds: unknown[] = [];
  if (q) {
    const digits = q.replace(/[^0-9]/g, '');
    const like = likeArg(q);
    const likePhone = digits.length >= 3 ? likeArg(digits) : null;
    countWhere.push(
      likePhone
        ? "(order_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR company_name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')"
        : "(order_no LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\' OR company_name LIKE ? ESCAPE '\\')",
    );
    countBinds.push(like, like, like);
    if (likePhone) countBinds.push(likePhone);
  }
  const countSql = `SELECT status, COUNT(*) AS n FROM shop_orders ${countWhere.length ? `WHERE ${countWhere.join(' AND ')}` : ''} GROUP BY status`;
  const countRes = await env.DB.prepare(countSql).bind(...countBinds).all<{ status: string; n: number }>();
  const counts: Record<string, number> = { all: 0 };
  for (const s of SHOP_ORDER_STATUSES) counts[s] = 0;
  for (const row of countRes.results ?? []) {
    const n = Number(row.n) || 0;
    if (row.status in counts) counts[row.status] = n;
    counts.all += n;
  }

  // ‘취소·반품 요청’ 칩 숫자 — 접수 중(status=requested)인 요청이 있는 주문 수 (검색어 q 적용)
  let claimsCountSql =
    "SELECT COUNT(DISTINCT c.order_no) AS n FROM shop_order_claims c JOIN shop_orders o ON o.order_no = c.order_no WHERE c.status = 'requested'";
  const claimsCountBinds: unknown[] = [];
  if (q) {
    const digits = q.replace(/[^0-9]/g, '');
    const like = likeArg(q);
    const likePhone = digits.length >= 3 ? likeArg(digits) : null;
    claimsCountSql += likePhone
      ? " AND (o.order_no LIKE ? ESCAPE '\\' OR o.customer_name LIKE ? ESCAPE '\\' OR o.company_name LIKE ? ESCAPE '\\' OR o.phone LIKE ? ESCAPE '\\')"
      : " AND (o.order_no LIKE ? ESCAPE '\\' OR o.customer_name LIKE ? ESCAPE '\\' OR o.company_name LIKE ? ESCAPE '\\')";
    claimsCountBinds.push(like, like, like);
    if (likePhone) claimsCountBinds.push(likePhone);
  }
  try {
    const cc = await env.DB.prepare(claimsCountSql).bind(...claimsCountBinds).first<{ n: number }>();
    counts.claims = Number(cc?.n ?? 0);
  } catch {
    counts.claims = 0;
  }

  // 매출 요약 — 전체 주문의 (접수 시각 · 상태 · 합계) 만 읽어 집계한다 (금액 계산은 summarizeShopSales)
  const salesRows = await env.DB.prepare('SELECT created_at, status, subtotal_krw FROM shop_orders')
    .all<{ created_at: number; status: string; subtotal_krw: number }>();
  const now = Date.now();
  const sales = summarizeShopSales(salesRows.results ?? [], now);

  return json({
    ok: true,
    orders: ordersWithClaims,
    total,
    limit,
    offset,
    hasMore: offset + orders.length < total,
    counts,
    statuses: SHOP_ORDER_STATUSES,
    revenueStatuses: SHOP_REVENUE_STATUSES,
    sales,
    notice: SHOP_PRICE_NOTICE,
  });
};
