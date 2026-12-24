/**
 * GET /api/quote-admin/requests — 고객이 공유 견적서에서 보낸 상담 신청 목록
 *  - Authorization: Bearer <관리자 토큰> (대표·운영자 모두 가능)
 *  - 최근 갱신 순 최대 100건.
 *  - 반환: { ok:true, requests:[{ id, shareId, site, unit, customer, note, gradeName, options, total, summary, createdAt, updatedAt }] }
 */

import { json } from '../../../_lib/http';
import { requireQuoteAdmin } from '../../../_lib/quote-admin';
import type { PagesContext } from '../../../_lib/types';

interface Row {
  id: number;
  share_id: string;
  payload: string;
  created_at: number;
  updated_at: number;
  share_payload: string | null;
}

function parseObj(s: string | null): Record<string, unknown> {
  if (!s) return {};
  try {
    const v = JSON.parse(s);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch (e) {
    return {};
  }
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireQuoteAdmin(request, env.DB);
  const res = await env.DB.prepare(
    `SELECT r.id, r.share_id, r.payload, r.created_at, r.updated_at, s.payload AS share_payload
       FROM quote_request r
       LEFT JOIN quote_share s ON s.id = r.share_id
      ORDER BY r.updated_at DESC
      LIMIT 100`,
  ).all<Row>();

  const requests = (res.results || []).map((row) => {
    const p = parseObj(row.payload);
    const share = parseObj(row.share_payload);
    const q = (share.quote && typeof share.quote === 'object' ? share.quote : {}) as Record<string, unknown>;
    const opts = Array.isArray(p.options) ? (p.options as Array<Record<string, unknown>>) : [];
    return {
      id: row.id,
      shareId: row.share_id,
      site: String(p.site || q.site || ''),
      unit: String(p.unit || q.unit || ''),
      customer: String(p.customer || q.customer || ''),
      note: String(p.note || ''),
      gradeName: String(p.gradeName || ''),
      options: opts.map((o) => ({
        id: String(o.id || ''),
        name: String(o.name || ''),
        amount: Number(o.amount) || 0,
      })),
      total: Number(p.total) || 0,
      summary: String(p.summary || ''),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  return json({ ok: true, requests });
};
