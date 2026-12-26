import { ensurePlatformSchema } from '../../_lib/admin';
import { json } from '../../_lib/http';
import { INFO_CATEGORIES, INFO_ORDER_BY, infoRowToPublic } from '../../_lib/info';
import type { InfoItemRow } from '../../_lib/info';
import type { PagesContext } from '../../_lib/types';

/**
 * GET /api/info — 현장 정보 헤드라인 공개 목록 (로그인 없이 부른다)
 *   ?limit=20 (1~50) · ?category=자격증|교육|훈련|채용|정책 (선택)
 *   숨김(hidden = 1) 항목은 빼고, 고정 → 최신 게시일 → 최신 등록 순으로 돌려준다.
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '20') || 20, 1), 50);
  const rawCategory = (url.searchParams.get('category') ?? '').trim();
  const category = (INFO_CATEGORIES as readonly string[]).includes(rawCategory) ? rawCategory : '';

  const baseSelect = `SELECT id, title, summary, category, source, url, published_at, pinned, hidden, created_at
                        FROM info_items
                       WHERE hidden = 0`;
  const stmt = category
    ? env.DB.prepare(`${baseSelect} AND category = ? ORDER BY ${INFO_ORDER_BY} LIMIT ?`).bind(category, limit)
    : env.DB.prepare(`${baseSelect} ORDER BY ${INFO_ORDER_BY} LIMIT ?`).bind(limit);

  const { results } = await stmt.all<InfoItemRow>();
  const items = (results ?? []).map(infoRowToPublic);
  return json({ ok: true, count: items.length, items });
};
