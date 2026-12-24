/**
 * POST /api/quote/request
 *  - 고객이 공유 견적서(?id=) 화면에서 「상담 신청 보내기」를 누르면 상담 신청을 접수한다.
 *  - body: JSON { id, note?, grade?, gradeName?, options?, total?, summary? }
 *      · id 는 견적서 공유 id(12자리). quote_share 에 있는 견적서만 접수한다.
 *  - 같은 견적서·같은 기기(IP 해시)에서 다시 보내면 마지막 신청 내용으로 덮어쓴다.
 *  - 반환: { ok:true, id, updated, at }
 */

import { ApiError, json, readJson } from '../../_lib/http';
import { sha256Hex } from '../../_lib/auth';
import { clientIp } from '../../_lib/quote-admin';
import type { PagesContext } from '../../_lib/types';

const ID_RE = /^[a-z0-9]{12}$/;
const MAX_NOTE = 500;
/** 같은 IP 에서 한 시간에 만들 수 있는 신청 행 수 (남용 방지) */
const MAX_NEW_PER_HOUR = 30;

interface ShareRow {
  payload: string;
}
interface RequestRow {
  id: number;
  created_at: number;
  updated_at: number;
}

function text(v: unknown, max: number): string {
  return String(v == null ? '' : v).trim().slice(0, max);
}

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const body = await readJson(request);
  const shareId = text(body.id, 40).toLowerCase();
  if (!ID_RE.test(shareId)) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크 주소를 다시 확인해 주세요.');
  }
  const share = await env.DB.prepare('SELECT payload FROM quote_share WHERE id = ?')
    .bind(shareId)
    .first<ShareRow>();
  if (!share) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크 주소를 다시 확인해 주세요.');
  }

  let quote: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(share.payload) as { quote?: unknown };
    if (parsed && parsed.quote && typeof parsed.quote === 'object' && !Array.isArray(parsed.quote)) {
      quote = parsed.quote as Record<string, unknown>;
    }
  } catch (e) {
    quote = {};
  }

  const note = text(body.note, MAX_NOTE);
  const grade = text(body.grade, 20);
  const gradeName = text(body.gradeName, 40);
  const summary = text(body.summary, 200);
  const total = Math.max(0, Math.round(Number(body.total) || 0));
  const rawOpts = Array.isArray(body.options) ? body.options : [];
  const options = rawOpts.slice(0, 30).map((o) => {
    const it = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
    return {
      id: text(it.id, 40),
      name: text(it.name, 60),
      amount: Math.max(0, Math.round(Number(it.amount) || 0)),
    };
  });

  const now = Date.now();
  const ipHash = (await sha256Hex('quote-request:' + clientIp(request))).slice(0, 24);
  const existing = await env.DB.prepare(
    'SELECT id, created_at, updated_at FROM quote_request WHERE share_id = ? AND ip_hash = ?',
  )
    .bind(shareId, ipHash)
    .first<RequestRow>();

  if (!existing) {
    const countRow = await env.DB.prepare(
      'SELECT COUNT(*) AS c FROM quote_request WHERE ip_hash = ? AND created_at > ?',
    )
      .bind(ipHash, now - 3600_000)
      .first<{ c: number }>();
    if (countRow && Number(countRow.c) >= MAX_NEW_PER_HOUR) {
      throw new ApiError(429, 'rate_limited', '짧은 시간에 신청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
    }
  }

  const payload = JSON.stringify({
    site: text(quote.site, 80),
    unit: text(quote.unit, 80),
    customer: text(quote.customer, 60),
    note,
    grade,
    gradeName,
    options,
    total,
    summary,
  });

  let rowId = existing ? existing.id : 0;
  if (existing) {
    await env.DB.prepare('UPDATE quote_request SET payload = ?, updated_at = ? WHERE id = ?')
      .bind(payload, now, existing.id)
      .run();
  } else {
    const res = await env.DB.prepare(
      `INSERT INTO quote_request (share_id, ip_hash, payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
      .bind(shareId, ipHash, payload, now, now)
      .run();
    rowId = Number((res.meta && (res.meta as { last_row_id?: number }).last_row_id) || 0);
  }

  return json({ ok: true, id: rowId, updated: !!existing, at: now }, existing ? 200 : 201);
};
