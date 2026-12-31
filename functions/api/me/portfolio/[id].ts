/**
 * PATCH  /api/me/portfolio/:id — 내 포트폴리오 항목 수정 (설명·제목·분류·순서·사진 교체)
 * DELETE /api/me/portfolio/:id — 내 포트폴리오 항목 삭제 (소프트 삭제 · deleted_at)
 *
 *  · 로그인 필수 · 본인(item.user_id === 나) 항목만 — 남의 항목은 있는지조차 알려 주지 않는다(404)
 */
import { requireUser } from '../../../_lib/auth';
import { json, notFound, readJson, vInt, vStr } from '../../../_lib/http';
import {
  PORTFOLIO_CATEGORY_MAX,
  PORTFOLIO_IMAGE_MAX_CHARS,
  PORTFOLIO_TEXT_MAX,
  toPortfolioDto,
  validateImageUrl,
  type PortfolioRow,
} from '../../../_lib/profilePage';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

async function ownItem(env: PagesContext['env'], userId: string, id: string): Promise<PortfolioRow> {
  const row = await env.DB.prepare(
    'SELECT * FROM user_portfolio_items WHERE id = ? AND user_id = ? AND deleted_at IS NULL',
  )
    .bind(id, userId)
    .first<PortfolioRow>();
  if (!row) throw notFound('포트폴리오 항목을 찾을 수 없어요.');
  return row;
}

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const id = params.id;
  await ownItem(env, user.id, id);

  const sets: string[] = [];
  const binds: unknown[] = [];
  if (body.caption !== undefined) {
    const caption = vStr(body.caption, '설명', { min: 0, max: PORTFOLIO_TEXT_MAX, optional: true });
    sets.push('caption = ?');
    binds.push(caption);
  }
  if (body.title !== undefined) {
    const title = vStr(body.title, '제목', { min: 0, max: PORTFOLIO_TEXT_MAX, optional: true });
    sets.push('title = ?');
    binds.push(title);
  }
  if (body.category !== undefined) {
    const category = vStr(body.category, '분류', { min: 0, max: PORTFOLIO_CATEGORY_MAX, optional: true });
    sets.push('category = ?');
    binds.push(category);
  }
  if (body.sortOrder !== undefined) {
    const sortOrder = vInt(body.sortOrder, '순서', { min: 0, max: 999 });
    sets.push('sort_order = ?');
    binds.push(sortOrder);
  }
  if (body.imageUrl !== undefined) {
    const imageUrl = validateImageUrl(body.imageUrl, '포트폴리오 사진', PORTFOLIO_IMAGE_MAX_CHARS);
    sets.push('image_url = ?');
    binds.push(imageUrl);
  }
  if (sets.length) {
    binds.push(id, user.id);
    await env.DB.prepare(
      `UPDATE user_portfolio_items SET ${sets.join(', ')} WHERE id = ? AND user_id = ? AND deleted_at IS NULL`,
    )
      .bind(...binds)
      .run();
  }
  const row = await ownItem(env, user.id, id);
  return json({ ok: true, item: toPortfolioDto(row) });
};

export const onRequestDelete = async ({ env, request, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const id = params.id;
  await ownItem(env, user.id, id);
  await env.DB.prepare('UPDATE user_portfolio_items SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL')
    .bind(Date.now(), id, user.id)
    .run();
  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM user_portfolio_items WHERE user_id = ? AND deleted_at IS NULL',
  )
    .bind(user.id)
    .first<{ n: number }>();
  return json({ ok: true, deleted: true, counts: { portfolio: Number(countRow?.n ?? 0) } });
};
