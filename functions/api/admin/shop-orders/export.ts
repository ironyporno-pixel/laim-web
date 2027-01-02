/**
 * GET /api/admin/shop-orders/export — 자재 주문 CSV 내려받기 (관리자 전용 · 2027-01-02 · 3차)
 *
 *  · 쿼리 status · q 는 목록(/api/admin/shop-orders)과 같은 규칙
 *      - status: '' · 'all' = 전체, 'claims' = 접수 중인 취소·반품·교환 요청이 있는 주문, 아니면 SHOP_ORDER_STATUSES 중 하나
 *      - q: 주문번호 · 연락처(숫자만) · 고객 이름 · 업체명 부분 검색
 *  · 응답: UTF-8 BOM 포함 CSV(text/csv; charset=utf-8) · 첨부 파일 이름 laim-shop-orders-YYYYMMDD-HHmm.csv
 *      - 엑셀에서 바로 열어도 한글이 깨지지 않는다(BOM) · CRLF 줄바꿈
 *      - '=', '+', '-', '@' 로 시작하는 칸은 앞에 ' 를 붙여 수식 인젝션을 막는다(csvSafeCell)
 *      - 컬럼: 주문번호 · 상태 · 접수일시 · 고객명 · 연락처 · 이메일 · 업체명 · 배송지 주소 · 품목/옵션 요약 ·
 *        상품금액 · 배송비 · 총금액 · 증빙 구분 · 사업자번호/현금영수증 · 택배사 · 송장번호 · 메모 · 최신 클레임
 *  · 최대 5,000행까지(최신 접수순). 그보다 많으면 기간·상태·검색어로 좁혀 받는다.
 */

import { requireAdmin } from '../../../_lib/admin';
import { badRequest } from '../../../_lib/http';
import {
  ensureShopSchema,
  isShopOrderStatus,
  toShopOrdersCsv,
  type ShopClaimRow,
  type ShopOrderRow,
} from '../../../_lib/shop';
import type { PagesContext } from '../../../_lib/types';

const SELECT_COLS = `order_no, created_at, status, customer_name, phone, email, company_name, site_address, memo,
  items_json, item_count, line_count, subtotal_krw, is_sample_price, ip_hash,
  status_updated_at, status_reason, payment_status, payment_key, payment_amount, payment_method, paid_at,
  shipping_fee, total_krw, tax_type, tax_biz_no, tax_biz_name, tax_email, cash_identify, cash_usage,
  carrier, tracking_no, shipped_at`;

const MAX_ROWS = 5000;

function likeArg(q: string): string {
  return `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);

  const url = new URL(request.url);
  const rawStatus = (url.searchParams.get('status') ?? '').trim();
  const claimsOnly = rawStatus === 'claims';
  const status = rawStatus && rawStatus !== 'all' && !claimsOnly ? rawStatus : '';
  if (status && !isShopOrderStatus(status)) {
    throw badRequest('상태 값이 올바르지 않아요.', { status: 'invalid' });
  }
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 60);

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

  const res = await env.DB.prepare(
    `SELECT ${SELECT_COLS} FROM shop_orders ${whereSql} ORDER BY created_at DESC, order_no DESC LIMIT ?`,
  )
    .bind(...binds, MAX_ROWS)
    .all<ShopOrderRow>();
  const rows = res.results ?? [];

  // 최신 클레임 한 줄 — 주문마다 가장 최근 요청 (최신순)
  const claimsByOrder = new Map<string, ShopClaimRow[]>();
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100).map((r) => r.order_no);
    const marks = chunk.map(() => '?').join(',');
    const cRes = await env.DB.prepare(
      `SELECT id, order_no, kind, reason, detail, status, admin_note, created_at, updated_at
         FROM shop_order_claims WHERE order_no IN (${marks}) ORDER BY created_at DESC, id DESC`,
    )
      .bind(...chunk)
      .all<ShopClaimRow>();
    for (const c of cRes.results ?? []) {
      const arr = claimsByOrder.get(c.order_no) ?? [];
      arr.push(c);
      claimsByOrder.set(c.order_no, arr);
    }
  }

  const csv = toShopOrdersCsv(rows, claimsByOrder);
  const kst = new Date(Date.now() + 9 * 3600 * 1000).toISOString();
  const stamp = `${kst.slice(0, 10).replace(/-/g, '')}-${kst.slice(11, 16).replace(':', '')}`;
  const filename = `laim-shop-orders-${stamp}.csv`;

  await env.DB.prepare(
    'INSERT INTO admin_logs (admin_id, admin_name, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(
      admin.id,
      admin.name ?? '',
      'shop_orders.export',
      'shop_orders',
      filename,
      `CSV ${rows.length}행 · status=${status || (claimsOnly ? 'claims' : 'all')}${q ? ` · q=${q}` : ''}`,
      Date.now(),
    )
    .run()
    .catch(() => {});

  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
};
