import { requireAdmin } from '../../../_lib/admin';
import { json } from '../../../_lib/http';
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
  } catch {
    return {};
  }
}

/**
 * GET /api/admin/quote-requests — 견적서 공유 링크에서 고객이 보낸 상담 신청 목록 (관리자 전용)
 *  · quote_request 를 최근 갱신 순 최대 100건, payload(JSON)를 안전하게 파싱해 돌려준다.
 *  · 고객이 본 공유 견적서(/q/<share_id>)의 site · unit · customer 로 빈칸을 보완한다.
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '100') || 100, 1), 300);

  const res = await env.DB.prepare(
    `SELECT r.id, r.share_id, r.payload, r.created_at, r.updated_at, s.payload AS share_payload
       FROM quote_request r
       LEFT JOIN quote_share s ON s.id = r.share_id
      ORDER BY r.updated_at DESC
      LIMIT ?`,
  )
    .bind(limit)
    .all<Row>();

  const requests = (res.results ?? []).map((row) => {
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
      grade: String(p.grade || ''),
      gradeName: String(p.gradeName || ''),
      options: opts.map((o) => ({
        id: String(o.id || ''),
        name: String(o.name || ''),
        amount: Number(o.amount) || 0,
      })),
      total: Number(p.total) || 0,
      summary: String(p.summary || ''),
      shareUrl: `https://laim.co.kr/q/${row.share_id}`,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  return json({ ok: true, requests, count: requests.length });
};
