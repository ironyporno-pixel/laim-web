/**
 * /api/shop/products/:id/qna — 상품 Q&A 공개 목록 · 질문 등록 (2027-01-02 · 5차)
 *
 *  · GET  ?page=1&limit=10 — 그 상품(sku=:id)의 질문·답변 목록 (최신순 · 페이지네이션 · 비밀글 제외)
 *         응답: { ok:true, productId, questions:[{id, authorName, body, isSecret, status:'open'|'answered', answerCount, answers:[{id, author, authorName, body, createdAt}], createdAt}],
 *                total, page, limit, hasMore, answeredCount }
 *  · POST (로그인 필수 · Bearer) body { body, isSecret? } — 질문 2~500자 · 사용자별 한 시간 10건(429 qna_rate_limited)
 *         상품이 없으면 404 product_not_found · 반환 201 { ok:true, question:{…}, message }
 */

import { requireUser } from '../../../../_lib/auth';
import { ApiError, badRequest, json, notFound, readJson } from '../../../../_lib/http';
import { ensureShopSchema, loadShopCatalog } from '../../../../_lib/shop';
import {
  SHOP_QNA_LIMITS,
  SHOP_QNA_RATE_MESSAGE,
  SHOP_QNA_RATE_WINDOW_MS,
  cleanQnaText,
  ensureShopQnaSchema,
  toPublicQnaDto,
  type ShopQnaAnswerRow,
  type ShopQnaQuestionRow,
} from '../../../../_lib/shopQna';
import type { PagesContext } from '../../../../_lib/types';

async function productExists(env: PagesContext['env'], sku: string): Promise<boolean> {
  const catalog = await loadShopCatalog(env.DB);
  return catalog.has(sku);
}

export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const sku = String(params?.id ?? '').trim().toUpperCase();
  if (!sku) throw badRequest('상품을 찾을 수 없어요.');
  await ensureShopSchema(env.DB);
  await ensureShopQnaSchema(env.DB);
  if (!(await productExists(env, sku))) throw notFound('상품을 찾을 수 없어요.');

  const url = new URL(request.url);
  const pageRaw = Math.floor(Number(url.searchParams.get('page') ?? '1') || 1);
  const page = Math.max(1, pageRaw);
  const limitRaw = Math.floor(Number(url.searchParams.get('limit') ?? String(SHOP_QNA_LIMITS.pageSize)) || SHOP_QNA_LIMITS.pageSize);
  const limit = Math.min(Math.max(limitRaw, 1), SHOP_QNA_LIMITS.pageSizeMax);
  const offset = (page - 1) * limit;

  const totalRow = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM shop_qna_questions WHERE product_id = ? AND deleted_at IS NULL AND is_secret = 0',
  )
    .bind(sku)
    .first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);
  const answeredRow = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM shop_qna_questions WHERE product_id = ? AND deleted_at IS NULL AND is_secret = 0 AND status = 'answered'",
  )
    .bind(sku)
    .first<{ n: number }>();
  const answeredCount = Number(answeredRow?.n ?? 0);

  const qRes = await env.DB.prepare(
    `SELECT id, product_id, user_id, author_name, body, is_secret, status, created_at, deleted_at
       FROM shop_qna_questions
      WHERE product_id = ? AND deleted_at IS NULL AND is_secret = 0
      ORDER BY created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(sku, limit, offset)
    .all<ShopQnaQuestionRow>();
  const rows = qRes.results ?? [];

  const answersByQ = new Map<number, ShopQnaAnswerRow[]>();
  if (rows.length) {
    const marks = rows.map(() => '?').join(',');
    const aRes = await env.DB.prepare(
      `SELECT id, question_id, author, author_name, body, created_at
         FROM shop_qna_answers WHERE question_id IN (${marks}) ORDER BY created_at ASC, id ASC`,
    )
      .bind(...rows.map((r) => r.id))
      .all<ShopQnaAnswerRow>();
    for (const a of aRes.results ?? []) {
      const arr = answersByQ.get(Number(a.question_id)) ?? [];
      arr.push(a);
      answersByQ.set(Number(a.question_id), arr);
    }
  }

  return json(
    {
      ok: true,
      productId: sku,
      questions: rows.map((r) => toPublicQnaDto(r, answersByQ.get(Number(r.id)) ?? [])),
      total,
      answeredCount,
      page,
      limit,
      hasMore: offset + rows.length < total,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  const sku = String(params?.id ?? '').trim().toUpperCase();
  if (!sku) throw badRequest('상품을 찾을 수 없어요.');
  await ensureShopSchema(env.DB);
  await ensureShopQnaSchema(env.DB);
  if (!(await productExists(env, sku))) throw new ApiError(404, 'product_not_found', '상품을 찾을 수 없어요.');

  const raw = await readJson(request);
  const body = cleanQnaText(raw.body, SHOP_QNA_LIMITS.bodyMax + 50);
  if (body.length < SHOP_QNA_LIMITS.bodyMin) {
    throw badRequest('질문을 2자 이상 입력해 주세요.', { body: '질문을 2자 이상 입력해 주세요.' });
  }
  if (body.length > SHOP_QNA_LIMITS.bodyMax) {
    throw badRequest(`질문은 ${SHOP_QNA_LIMITS.bodyMax}자 이하로 입력해 주세요.`, {
      body: `질문은 ${SHOP_QNA_LIMITS.bodyMax}자 이하로 입력해 주세요.`,
    });
  }
  const isSecret = raw.isSecret === true || raw.isSecret === 1 || raw.isSecret === '1' ? 1 : 0;

  // 레이트 리밋 — 사용자별 한 시간 10건 (shop_qna_questions 표로 센다)
  const now = Date.now();
  const used = await env.DB.prepare('SELECT COUNT(*) AS n FROM shop_qna_questions WHERE user_id = ? AND created_at > ?')
    .bind(user.id, now - SHOP_QNA_RATE_WINDOW_MS)
    .first<{ n: number }>();
  if (Number(used?.n ?? 0) >= SHOP_QNA_LIMITS.perHour) {
    throw new ApiError(429, 'qna_rate_limited', SHOP_QNA_RATE_MESSAGE);
  }

  const r = await env.DB.prepare(
    `INSERT INTO shop_qna_questions (product_id, user_id, author_name, body, is_secret, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
  )
    .bind(sku, user.id, String(user.name || '').slice(0, 40), body, isSecret, now)
    .run();
  const id = Number(r.meta?.last_row_id ?? 0);
  const row: ShopQnaQuestionRow = {
    id,
    product_id: sku,
    user_id: user.id,
    author_name: String(user.name || ''),
    body,
    is_secret: isSecret,
    status: 'open',
    created_at: now,
    deleted_at: null,
  };
  return json(
    {
      ok: true,
      question: toPublicQnaDto(row, []),
      message: '질문을 남겼어요. 확인 후 답변드릴게요.',
    },
    201,
  );
};
