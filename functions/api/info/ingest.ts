import { ensurePlatformSchema } from '../../_lib/admin';
import { safeEqual } from '../../_lib/auth';
import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import { insertInfoItems } from '../../_lib/info';
import type { PagesContext } from '../../_lib/types';

const MAX_ITEMS_PER_CALL = 50;

/**
 * POST /api/info/ingest — 자동 수집기(매일 예약 작업) 전용. 세션 없이 토큰만으로 항목을 넣는다.
 *
 *   헤더:  x-ingest-token: <env.INFO_INGEST_TOKEN>
 *   본문:  { "items": [ { title, summary, category, source, url, publishedAt }, ... ] }
 *          또는 항목 하나만 { "title": ..., "url": ... }
 *
 *   · INFO_INGEST_TOKEN 이 환경변수에 없으면 503 ingest_disabled (사이트 다른 기능은 영향 없음)
 *   · 토큰이 다르면 401 unauthorized
 *   · 항목 하나가 잘못돼도 나머지는 넣고, 잘못된 항목은 results[].status = 'invalid' + reason 으로 알려 준다
 *   · 같은 url 은 건너뛴다(skipped, reason 'duplicate_url') — 다시 보내도 안전하다
 *   · 자동 수집으로 넣는 항목은 고정(pinned)·숨김(hidden) 없이 공개로만 들어간다
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const expected = (env.INFO_INGEST_TOKEN ?? '').trim();
  if (!expected) {
    throw new ApiError(
      503,
      'ingest_disabled',
      '정보 수집 토큰(INFO_INGEST_TOKEN)이 아직 설정되지 않았어요.',
    );
  }
  const given = (request.headers.get('x-ingest-token') ?? '').trim();
  if (!given || !safeEqual(given, expected)) {
    throw new ApiError(401, 'unauthorized', '수집 토큰(x-ingest-token)이 올바르지 않아요.');
  }

  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const items = Array.isArray(body.items) ? (body.items as unknown[]) : [body];
  if (!items.length) throw badRequest('items 가 비어 있어요.');
  if (items.length > MAX_ITEMS_PER_CALL) {
    throw badRequest(`한 번에 ${MAX_ITEMS_PER_CALL}건까지 보낼 수 있어요.`);
  }

  const result = await insertInfoItems(env.DB, items, { allowPinnedAndHidden: false });
  return json({ ok: true, received: items.length, ...result });
};
