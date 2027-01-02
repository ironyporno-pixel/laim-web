/**
 * /api/ops/shop/qna — 상품 Q&A 관리자 처리 (2027-01-02 · 5차)
 *
 *  · 관리자 인증(Bearer · 기존 자재 주문 관리자 API 와 같은 requireAdmin) — 미로그인 401 · 비관리자 403
 *  · GET ?status=open|answered|all&productId=&page=&limit=
 *        — 질문 카드(질문 + 답변 목록) · 미답변 먼저 · { ok:true, questions:[…], total, page, limit, hasMore, counts:{open, answered, hidden, all} }
 *  · POST body:
 *      { action:'answer', questionId, body }  — 답변 등록(1~1000자 · 관리자 이름으로) → 질문 status 'answered'
 *      { action:'hide', questionId }          — 숨김(deleted_at = 지금) · 공개 목록에서 빠진다
 *      { action:'restore', questionId }       — 숨김 해제
 *  · 같은 처리: /api/admin/shop-qna (re-export)
 *  · 답변은 상품 정보(옵션 · 가격 · 배송비 · 반품 규정)에서 확인되는 내용만 근거로 적는다 (SHOP_QNA_ANSWER_RULE_HINT).
 */

import { logAdminAction, requireAdmin } from '../../../_lib/admin';
import { badRequest, json, notFound, readJson } from '../../../_lib/http';
import { ensureShopSchema } from '../../../_lib/shop';
import {
  SHOP_QNA_LIMITS,
  cleanQnaText,
  ensureShopQnaSchema,
  toAdminQnaDto,
  type ShopQnaAnswerRow,
  type ShopQnaQuestionRow,
} from '../../../_lib/shopQna';
import type { PagesContext } from '../../../_lib/types';

const STATUSES = ['open', 'answered', 'hidden', 'all'] as const;

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  await ensureShopQnaSchema(env.DB);

  const url = new URL(request.url);
  const statusRaw = (url.searchParams.get('status') ?? 'open').trim();
  const status = (STATUSES as readonly string[]).includes(statusRaw) ? statusRaw : 'open';
  const productId = (url.searchParams.get('productId') ?? '').trim().toUpperCase().slice(0, 40);
  const pageRaw = Math.floor(Number(url.searchParams.get('page') ?? '1') || 1);
  const page = Math.max(1, pageRaw);
  const limitRaw = Math.floor(Number(url.searchParams.get('limit') ?? '20') || 20);
  const limit = Math.min(Math.max(limitRaw, 1), 50);
  const offset = (page - 1) * limit;

  const conds: string[] = [];
  const binds: unknown[] = [];
  if (status === 'hidden') {
    conds.push('deleted_at IS NOT NULL');
  } else {
    conds.push('deleted_at IS NULL');
    if (status === 'open') conds.push("status = 'open'");
    if (status === 'answered') conds.push("status = 'answered'");
  }
  if (productId) {
    conds.push('product_id = ?');
    binds.push(productId);
  }
  const where = `WHERE ${conds.join(' AND ')}`;

  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS n FROM shop_qna_questions ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  const total = Number(totalRow?.n ?? 0);

  const qRes = await env.DB.prepare(
    `SELECT id, product_id, user_id, author_name, body, is_secret, status, created_at, deleted_at
       FROM shop_qna_questions ${where}
      ORDER BY CASE WHEN status = 'open' AND deleted_at IS NULL THEN 0 ELSE 1 END, created_at DESC, id DESC
      LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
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

  const countRows = await env.DB.prepare(
    `SELECT
       SUM(CASE WHEN deleted_at IS NULL AND status = 'open' THEN 1 ELSE 0 END) AS open,
       SUM(CASE WHEN deleted_at IS NULL AND status = 'answered' THEN 1 ELSE 0 END) AS answered,
       SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS hidden,
       COUNT(*) AS total
     FROM shop_qna_questions${productId ? ' WHERE product_id = ?' : ''}`,
  )
    .bind(...(productId ? [productId] : []))
    .first<{ open: number | null; answered: number | null; hidden: number | null; total: number | null }>();
  const counts = {
    open: Number(countRows?.open ?? 0),
    answered: Number(countRows?.answered ?? 0),
    hidden: Number(countRows?.hidden ?? 0),
    all: Number(countRows?.total ?? 0),
  };

  return json(
    {
      ok: true,
      questions: rows.map((r) => toAdminQnaDto(r, answersByQ.get(Number(r.id)) ?? [])),
      total,
      page,
      limit,
      hasMore: offset + rows.length < total,
      counts,
      status,
    },
    200,
    { 'Cache-Control': 'no-store' },
  );
};

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const admin = await requireAdmin(request, env);
  await ensureShopSchema(env.DB);
  await ensureShopQnaSchema(env.DB);

  const raw = await readJson(request);
  const action = String(raw.action ?? '').trim();
  const questionId = Math.floor(Number(raw.questionId ?? raw.id ?? 0) || 0);
  if (!questionId) throw badRequest('질문을 찾을 수 없어요.', { questionId: 'invalid' });

  const q = await env.DB.prepare(
    'SELECT id, product_id, user_id, author_name, body, is_secret, status, created_at, deleted_at FROM shop_qna_questions WHERE id = ?',
  )
    .bind(questionId)
    .first<ShopQnaQuestionRow>();
  if (!q) throw notFound('질문을 찾을 수 없어요.');

  const now = Date.now();
  if (action === 'answer') {
    const body = cleanQnaText(raw.body, SHOP_QNA_LIMITS.answerMax + 50);
    if (body.length < SHOP_QNA_LIMITS.answerMin) {
      throw badRequest('답변 내용을 입력해 주세요.', { body: '답변 내용을 입력해 주세요.' });
    }
    if (body.length > SHOP_QNA_LIMITS.answerMax) {
      throw badRequest(`답변은 ${SHOP_QNA_LIMITS.answerMax}자 이하로 입력해 주세요.`, {
        body: `답변은 ${SHOP_QNA_LIMITS.answerMax}자 이하로 입력해 주세요.`,
      });
    }
    const adminName = String(admin.name || '').trim() || '라임';
    const ins = await env.DB.prepare(
      "INSERT INTO shop_qna_answers (question_id, author, author_name, body, created_at) VALUES (?, 'admin', ?, ?, ?)",
    )
      .bind(questionId, adminName, body, now)
      .run();
    await env.DB.prepare("UPDATE shop_qna_questions SET status = 'answered' WHERE id = ?").bind(questionId).run();
    await logAdminAction(env.DB, admin, {
      action: 'shop_qna.answer',
      targetType: 'shop_qna',
      targetId: String(questionId),
      detail: `${q.product_id} · ${body.slice(0, 120)}`,
    });
    const answerId = Number(ins.meta?.last_row_id ?? 0);
    return json(
      {
        ok: true,
        answer: { id: answerId, questionId, author: 'admin', authorName: adminName, body, createdAt: now },
        question: toAdminQnaDto({ ...q, status: 'answered' }, [
          {
            id: answerId,
            question_id: questionId,
            author: 'admin',
            author_name: adminName,
            body,
            created_at: now,
          },
        ]),
        message: '답변을 저장했어요.',
      },
      201,
    );
  }

  if (action === 'hide' || action === 'restore') {
    if (action === 'hide') {
      await env.DB.prepare('UPDATE shop_qna_questions SET deleted_at = ? WHERE id = ?').bind(now, questionId).run();
    } else {
      await env.DB.prepare('UPDATE shop_qna_questions SET deleted_at = NULL WHERE id = ?').bind(questionId).run();
    }
    await logAdminAction(env.DB, admin, {
      action: action === 'hide' ? 'shop_qna.hide' : 'shop_qna.restore',
      targetType: 'shop_qna',
      targetId: String(questionId),
      detail: `${q.product_id}`,
    });
    return json({
      ok: true,
      question: toAdminQnaDto({ ...q, deleted_at: action === 'hide' ? now : null }, []),
      message: action === 'hide' ? '질문을 숨겼어요.' : '숨김을 풀었어요.',
    });
  }

  throw badRequest('처리 종류(action)는 answer · hide · restore 중 하나예요.', { action: 'invalid' });
};
