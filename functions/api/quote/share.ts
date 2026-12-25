/**
 * GET /api/quote/share?id=<12자리 id>
 *  - 고객에게 보낸 공유 링크의 견적서를 읽기 전용으로 돌려준다.
 *  - 추측 불가능한 id 하나로만 접근한다. 목록·검색·삭제 API 는 없다.
 *  - 반환: { ok:true, id, quote, theme, contact, rev, createdAt, updatedAt } / 없으면 404
 *  - ETag(rev·updatedAt)로 브라우저 캐시를 재검증한다 — 내용이 그대로면 304 로 본문 없이 답한다.
 */

import { ApiError, badRequest, json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

const ID_RE = /^[a-z0-9]{12}$/;
/** 고객 견적서는 비공개 링크라 공유 캐시에는 두지 않되, 브라우저가 ETag 로 재검증하게 한다 */
const CACHE_CONTROL = 'private, max-age=0, must-revalidate';

interface ShareRow {
  id: string;
  payload: string;
  rev: number;
  created_at: number;
  updated_at: number;
}

interface ShareMeta {
  id: string;
  rev: number;
  updated_at: number;
}

function etagOf(id: string, rev: number, updatedAt: number): string {
  return '"q-' + id + '-' + rev + '-' + updatedAt + '"';
}

/** CDN 압축을 거치면 ETag 가 W/"…" 로 약해질 수 있어 접두사를 떼고 비교한다 */
function weakless(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').trim().toLowerCase();
  if (!id) throw badRequest('견적서 링크 주소가 올바르지 않아요.');
  if (!ID_RE.test(id)) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크 주소를 다시 확인해 주세요.');
  }

  /* 가벼운 메타 조회 — 내용이 그대로면 큰 payload 를 읽지 않고 304 로 답한다 */
  const meta = await env.DB.prepare('SELECT id, rev, updated_at FROM quote_share WHERE id = ?')
    .bind(id)
    .first<ShareMeta>();
  if (!meta) {
    throw new ApiError(404, 'not_found', '견적서를 찾을 수 없어요. 링크가 만료되었거나 주소가 바뀌었을 수 있어요.');
  }
  const metaEtag = etagOf(meta.id, meta.rev, meta.updated_at);
  const inm = request.headers.get('if-none-match') || '';
  if (inm && inm.split(',').some((t) => weakless(t) === metaEtag)) {
    return new Response(null, { status: 304, headers: { 'Cache-Control': CACHE_CONTROL, 'ETag': metaEtag } });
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

  return json(
    {
      ok: true,
      id: row.id,
      quote: parsed.quote,
      theme: typeof parsed.theme === 'string' ? parsed.theme : 'wood',
      contact: typeof parsed.contact === 'string' ? parsed.contact : '',
      rev: row.rev,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    200,
    { 'Cache-Control': CACHE_CONTROL, 'ETag': etagOf(row.id, row.rev, row.updated_at) },
  );
};
