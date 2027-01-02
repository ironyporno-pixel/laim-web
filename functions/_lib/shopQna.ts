/**
 * 자재 편집샵 상품 Q&A (질문 · 답변) — 2027-01-02 · 5차
 *
 *  · 표(0045): shop_qna_questions(질문) · shop_qna_answers(답변)
 *  · 공개 목록은 비밀글(is_secret)을 빼고 내려준다 — 비밀글은 글쓴이 본인과 관리자만 본다.
 *  · 질문 등록은 로그인 회원만 · 사용자별 한 시간 10건까지(429 qna_rate_limited).
 *  · 답변은 관리자(운영 콘솔 · /api/ops/shop/qna)만 단다 — 상품 정보(옵션·가격·배송비·반품 규정)에서 확인되는 내용만 근거로 적는다.
 */

import type { D1Database } from './types';

export const SHOP_QNA_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_qna_questions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    is_secret INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'answered')),
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,
  'CREATE INDEX IF NOT EXISTS idx_shop_qna_product ON shop_qna_questions(product_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_shop_qna_status ON shop_qna_questions(status, created_at DESC)',
  `CREATE TABLE IF NOT EXISTS shop_qna_answers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    question_id INTEGER NOT NULL REFERENCES shop_qna_questions(id) ON DELETE CASCADE,
    author TEXT NOT NULL DEFAULT 'admin' CHECK (author IN ('admin', 'user')),
    author_name TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS idx_shop_qna_answers_question ON shop_qna_answers(question_id, created_at ASC)',
];

export const SHOP_QNA_LIMITS = {
  bodyMin: 2,
  bodyMax: 500,
  answerMin: 1,
  answerMax: 1000,
  pageSize: 10,
  pageSizeMax: 30,
  /** 사용자별 한 시간 질문 한도 */
  perHour: 10,
} as const;

export const SHOP_QNA_RATE_WINDOW_MS = 60 * 60 * 1000;
export const SHOP_QNA_RATE_MESSAGE = '질문을 너무 많이 남겼어요. 잠시 후 다시 시도해 주세요.';
export const SHOP_QNA_ANSWER_RULE_HINT =
  '답변은 상품 정보(옵션 · 가격 · 배송비 · 반품 규정)에서 확인되는 내용만 적어 주세요. 확인되지 않은 사항은 담당자가 확인 후 안내드린다고 답해 주세요.';

/** 질문·답변에 쓰는 글 다듬기 — 줄바꿈 정리 · 앞뒤 공백 제거 */
export function cleanQnaText(v: unknown, max: number): string {
  return String(v ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .slice(0, max);
}

/** 화면에 보여 줄 글쓴이 이름 — 첫 글자만 남기고 가린다 ('김민수' → '김○○') */
export function maskQnaAuthor(name: unknown): string {
  const s = String(name ?? '').trim();
  if (!s) return '현장인';
  if (s.length === 1) return s;
  return s[0] + '○'.repeat(Math.min(3, s.length - 1));
}

export interface ShopQnaQuestionRow {
  id: number;
  product_id: string;
  user_id: string;
  author_name: string;
  body: string;
  is_secret: number;
  status: string;
  created_at: number;
  deleted_at: number | null;
}

export interface ShopQnaAnswerRow {
  id: number;
  question_id: number;
  author: string;
  author_name: string;
  body: string;
  created_at: number;
}

export function toQnaAnswerDto(a: ShopQnaAnswerRow) {
  return {
    id: Number(a.id) || 0,
    author: a.author === 'admin' ? ('admin' as const) : ('user' as const),
    authorName: a.author === 'admin' ? String(a.author_name || '라임') : maskQnaAuthor(a.author_name),
    body: String(a.body || ''),
    createdAt: Number(a.created_at) || 0,
  };
}

/** 공개 DTO — 비밀글 본문은 지우고, 글쓴이는 가린다 */
export function toPublicQnaDto(q: ShopQnaQuestionRow, answers: ShopQnaAnswerRow[], opts?: { secretHidden?: boolean }) {
  const hidden = !!opts?.secretHidden;
  return {
    id: Number(q.id) || 0,
    productId: String(q.product_id || ''),
    authorName: maskQnaAuthor(q.author_name),
    body: hidden ? '' : String(q.body || ''),
    isSecret: Number(q.is_secret) === 1,
    secretHidden: hidden,
    status: q.status === 'answered' ? ('answered' as const) : ('open' as const),
    answerCount: hidden ? 0 : answers.length,
    createdAt: Number(q.created_at) || 0,
    answers: hidden ? [] : answers.map(toQnaAnswerDto),
  };
}

/** 관리자 DTO — 전체(비밀글 본문·글쓴이 그대로) */
export function toAdminQnaDto(q: ShopQnaQuestionRow, answers: ShopQnaAnswerRow[]) {
  return {
    id: Number(q.id) || 0,
    productId: String(q.product_id || ''),
    userId: String(q.user_id || ''),
    authorName: String(q.author_name || ''),
    body: String(q.body || ''),
    isSecret: Number(q.is_secret) === 1,
    status: q.status === 'answered' ? ('answered' as const) : ('open' as const),
    createdAt: Number(q.created_at) || 0,
    deletedAt: q.deleted_at ? Number(q.deleted_at) : 0,
    answers: answers.map((a) => ({
      id: Number(a.id) || 0,
      author: a.author === 'admin' ? ('admin' as const) : ('user' as const),
      authorName: String(a.author_name || ''),
      body: String(a.body || ''),
      createdAt: Number(a.created_at) || 0,
    })),
  };
}

export async function ensureShopQnaSchema(db: D1Database): Promise<void> {
  for (const sql of SHOP_QNA_DDL) {
    try {
      await db.prepare(sql).run();
    } catch {
      /* 이미 있음 · 무시 */
    }
  }
}
