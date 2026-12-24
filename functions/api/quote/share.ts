/**
 * GET /api/quote/share?id=<12자리 id>
 *  - 고객에게 보낸 공유 링크의 견적서를 읽기 전용으로 돌려준다.
 *  - 추측 불가능한 id 하나로만 접근한다. 목록·검색·삭제 API 는 없다.
 *  - 반환: { ok:true, id, quote, theme, contact, rev, createdAt, updatedAt } / 없으면 404
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const ID_RE = /^[a-z0-9]{12}$/;

interface ShareRow {
  id: string;
  payload: string;
  rev: number;
  created_at: number;
  updated_at: number;
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').trim().toLowerCase();
  if (!id) throw badRequest('견적서 링크 주소가 올바르지 않아요.');
  if (!ID_RE.test(id)) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크 주소를 다시 확인해 주세요.');
  }

  const row = await env.DB.prepare(
    'SELECT id, payload, rev, created_at, updated_at FROM quote_share WHERE id = ?',
  )
    .bind(id)
    .first<ShareRow>();
  if (!row) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크가 만료되었거나 주소가 바뀌었을 수 있어요.');
  }

  let parsed: { quote?: unknown; theme?: unknown; contact?: unknown };
  try {
    parsed = JSON.parse(row.payload) as { quote?: unknown; theme?: unknown; contact?: unknown };
  } catch (e) {
    throw new ApiError(500, 'corrupt', '견적서를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.quote) {
    throw new ApiError(500, 'corrupt', '견적서를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.');
  }

  return json({
    ok: true,
    id: row.id,
    quote: parsed.quote,
    theme: typeof parsed.theme === 'string' ? parsed.theme : 'wood',
    contact: typeof parsed.contact === 'string' ? parsed.contact : '',
    rev: row.rev,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
};
