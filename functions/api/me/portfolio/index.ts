/**
 * POST /api/me/portfolio — 내 포트폴리오 사진 추가 (로그인 필수 · 본인만)
 *
 *  본문: { imageUrl: string, caption?: string, title?: string, category?: string }
 *    imageUrl : data:image/… data URL 또는 https 주소 · 60만 자 이하
 *    caption  : 설명 (40자 이하) — 시공 사례 캡션 · 결과 사진 설명
 *    title    : 제목 (40자 이하 · 선택)
 *    category : 분류 (20자 이하 · 선택)
 *
 *  · 활성 항목은 회원당 최대 24장(PORTFOLIO_MAX)
 *  · 새 항목은 맨 뒤에 붙는다(sort_order = 현재 최대 + 1)
 *  응답: { ok: true, item, counts: { portfolio } }
 */
import { randomHex, requireUser } from '../../../_lib/auth';
import { badRequest, json, readJson, vStr } from '../../../_lib/http';
import {
  PORTFOLIO_CATEGORY_MAX,
  PORTFOLIO_IMAGE_MAX_CHARS,
  PORTFOLIO_MAX,
  PORTFOLIO_TEXT_MAX,
  toPortfolioDto,
  validateImageUrl,
  type PortfolioRow,
} from '../../../_lib/profilePage';
import { ensurePlatformSchema } from '../../../_lib/schema';
import type { PagesContext } from '../../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const imageUrl = validateImageUrl(body.imageUrl, '포트폴리오 사진', PORTFOLIO_IMAGE_MAX_CHARS);
  const caption =
    body.caption === undefined ? '' : vStr(body.caption, '설명', { min: 0, max: PORTFOLIO_TEXT_MAX, optional: true });
  const title =
    body.title === undefined ? '' : vStr(body.title, '제목', { min: 0, max: PORTFOLIO_TEXT_MAX, optional: true });
  const category =
    body.category === undefined
      ? ''
      : vStr(body.category, '분류', { min: 0, max: PORTFOLIO_CATEGORY_MAX, optional: true });

  const countRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM user_portfolio_items WHERE user_id = ? AND deleted_at IS NULL',
  )
    .bind(user.id)
    .first<{ n: number }>();
  const count = Number(countRow?.n ?? 0);
  if (count >= PORTFOLIO_MAX) throw badRequest(`포트폴리오는 최대 ${PORTFOLIO_MAX}장까지 올릴 수 있어요.`);

  const orderRow = await env.DB.prepare(
    'SELECT COALESCE(MAX(sort_order), 0) AS m FROM user_portfolio_items WHERE user_id = ?',
  )
    .bind(user.id)
    .first<{ m: number }>();
  const sortOrder = Number(orderRow?.m ?? 0) + 1;

  const id = `pf_${randomHex(8)}`;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO user_portfolio_items (id, user_id, title, caption, category, image_url, sort_order, created_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  )
    .bind(id, user.id, title, caption, category, imageUrl, sortOrder, now)
    .run();

  const row = await env.DB.prepare('SELECT * FROM user_portfolio_items WHERE id = ?').bind(id).first<PortfolioRow>();
  return json({ ok: true, item: toPortfolioDto(row as PortfolioRow), counts: { portfolio: count + 1 } });
};
