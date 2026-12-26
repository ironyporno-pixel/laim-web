import { ensurePlatformSchema, logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, readJson } from '../../../_lib/http';
import { INFO_ORDER_BY, infoRowToAdmin, insertInfoItems } from '../../../_lib/info';
import type { InfoItemRow } from '../../../_lib/info';
import type { PagesContext } from '../../../_lib/types';

const MAX_ITEMS_PER_CALL = 100;

/**
 * GET /api/admin/info — 현장 정보 전체 목록 (숨김 포함, 관리자 전용)
 *   ?q=검색어 (제목 · 요약 · 출처) · ?status=visible|hidden · ?limit=200 (1~200)
 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim();
  const status = (url.searchParams.get('status') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '200') || 200, 1), 200);

  const where: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    where.push("(title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR source LIKE ? ESCAPE '\\')");
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    binds.push(like, like, like);
  }
  if (status === 'hidden') where.push('hidden = 1');
  else if (status === 'visible') where.push('hidden = 0');

  const sql =
    `SELECT id, title, summary, category, source, url, published_at, pinned, hidden, created_at
       FROM info_items
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${INFO_ORDER_BY}
      LIMIT ?`;
  const { results } = await env.DB.prepare(sql)
    .bind(...binds, limit)
    .all<InfoItemRow>();
  const items = (results ?? []).map(infoRowToAdmin);

  const totals = await env.DB.prepare(
    'SELECT COUNT(*) AS total, SUM(CASE WHEN hidden = 1 THEN 1 ELSE 0 END) AS hidden, SUM(CASE WHEN pinned = 1 THEN 1 ELSE 0 END) AS pinned FROM info_items',
  ).first<{ total: number | null; hidden: number | null; pinned: number | null }>();

  return json({
    ok: true,
    count: items.length,
    items,
    totals: {
      total: Number(totals?.total ?? 0),
      hidden: Number(totals?.hidden ?? 0),
      pinned: Number(totals?.pinned ?? 0),
    },
  });
};

/**
 * POST /api/admin/info — 항목 추가 (관리자 전용)
 *   본문: { items: [ {...}, ... ] }  또는 항목 하나 { title, summary, category, source, url, publishedAt, pinned, hidden }
 *   같은 url 은 건너뛴다. 결과: { ok, received, inserted, skipped, invalid, ids, results }
 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const items = Array.isArray(body.items) ? (body.items as unknown[]) : [body];
  if (!items.length) throw badRequest('items 가 비어 있어요.');
  if (items.length > MAX_ITEMS_PER_CALL) {
    throw badRequest(`한 번에 ${MAX_ITEMS_PER_CALL}건까지 넣을 수 있어요.`);
  }

  const result = await insertInfoItems(env.DB, items, { allowPinnedAndHidden: true });
  if (result.inserted > 0) {
    await logAdminAction(env.DB, admin, {
      action: 'info.add',
      targetType: 'info_item',
      targetId: result.ids.length === 1 ? result.ids[0] : '',
      detail: `정보 ${result.inserted}건 추가${result.skipped ? ` · 중복 ${result.skipped}건 건너뜀` : ''}${result.invalid ? ` · 실패 ${result.invalid}건` : ''}`,
    });
  }
  return json({ ok: true, received: items.length, ...result });
};
