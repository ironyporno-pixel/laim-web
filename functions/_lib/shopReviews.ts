/**
 * 자재 편집샵 시공 사진 리뷰 — 2027-01-02 · 6차
 *
 *  · 표(0046): shop_reviews — 상품(product_id=sku) · 주문(order_id=주문번호)마다 리뷰 1건(부분 유니크, 삭제된 글 제외)
 *  · 작성 자격: 그 상품을 실제 주문(order.items_json 에 sku)했고 **배송 완료(status='completed')** 인 주문의 주문자(로그인 회원의 휴대폰 = 주문 연락처)
 *  · 새 리뷰는 status 'pending' — 관리자 승인(published) 전에는 공개 목록에 안 보인다. 승인·숨김·복원은 운영 콘솔/관리자 API.
 *  · 사진(photo_url)은 선택 — https 주소 또는 작게 줄인 data:image (≤ 600,000자). 기존 이미지 압축(pickImages post 1080px)을 그대로 쓴다.
 *  · 평균 별점은 공개(published·삭제 안 됨) 리뷰만으로 계산한다.
 */

import type { D1Database } from './types';

export const SHOP_REVIEWS_DDL = [
  `CREATE TABLE IF NOT EXISTS shop_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    author_name TEXT NOT NULL DEFAULT '',
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    body TEXT NOT NULL DEFAULT '',
    photo_url TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'hidden')),
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
  )`,
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_reviews_order_product ON shop_reviews(order_id, product_id) WHERE deleted_at IS NULL',
  'CREATE INDEX IF NOT EXISTS idx_shop_reviews_product ON shop_reviews(product_id, status, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_shop_reviews_status ON shop_reviews(status, created_at DESC)',
];

export const SHOP_REVIEW_LIMITS = {
  bodyMin: 2,
  bodyMax: 500,
  photoMaxChars: 600_000,
  photoUrlMax: 500,
  pageSize: 10,
  pageSizeMax: 30,
} as const;

export const SHOP_REVIEW_STATUS_LABEL: Record<string, string> = {
  pending: '승인 대기',
  published: '게시됨',
  hidden: '숨김',
};

export type ShopReviewStatus = 'pending' | 'published' | 'hidden';

export function isShopReviewStatus(v: unknown): v is ShopReviewStatus {
  return v === 'pending' || v === 'published' || v === 'hidden';
}

export interface ShopReviewRow {
  id: number;
  product_id: string;
  order_id: string;
  user_id: string;
  author_name: string;
  rating: number;
  body: string;
  photo_url: string;
  status: string;
  created_at: number;
  deleted_at: number | null;
}

/** 별점 — 1~5 정수만 (아니면 0) */
export function parseShopRating(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1 || n > 5) return 0;
  return n;
}

/** 리뷰 글 다듬기 */
export function cleanReviewBody(v: unknown): string {
  return String(v ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, SHOP_REVIEW_LIMITS.bodyMax);
}

/**
 * 리뷰 사진 검증 — 비어 있으면 '' (사진 없이도 쓴다).
 *  · https:// 주소 (≤ 500자) 또는 작게 줄인 data:image/(jpeg|png|webp) (≤ 600,000자)
 */
export function validateReviewPhoto(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const s = String(raw ?? '').trim();
  if (!s) return { ok: true, value: '' };
  if (/^https:\/\/[^\s]+$/i.test(s) && s.length <= SHOP_REVIEW_LIMITS.photoUrlMax) return { ok: true, value: s };
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= SHOP_REVIEW_LIMITS.photoMaxChars) {
    return { ok: true, value: s };
  }
  if (s.length > SHOP_REVIEW_LIMITS.photoMaxChars) {
    return { ok: false, error: '리뷰 사진이 너무 커요. 한 장만, 조금 작게 줄여 주세요.' };
  }
  return { ok: false, error: '리뷰 사진은 이미지(jpeg · png · webp) 또는 https 주소만 올릴 수 있어요.' };
}

/** 화면에 보여 줄 글쓴이 — 첫 글자만 남기고 가린다 */
export function maskReviewAuthor(name: unknown): string {
  const s = String(name ?? '').trim();
  if (!s) return '현장인';
  if (s.length === 1) return s;
  return s[0] + '○'.repeat(Math.min(3, s.length - 1));
}

/** 공개 DTO — 사진 · 별점 · 글 · 가린 이름 (주문번호·전화번호는 절대 넣지 않는다) */
export function toPublicReviewDto(r: ShopReviewRow) {
  return {
    id: Number(r.id) || 0,
    productId: String(r.product_id || ''),
    authorName: maskReviewAuthor(r.author_name),
    rating: parseShopRating(r.rating),
    body: String(r.body || ''),
    photoUrl: String(r.photo_url || ''),
    /** 실제 구매(배송 완료) 확인된 리뷰 표시 */
    verifiedPurchase: true as const,
    createdAt: Number(r.created_at) || 0,
  };
}

/** 관리자 DTO */
export function toAdminReviewDto(r: ShopReviewRow) {
  return {
    id: Number(r.id) || 0,
    productId: String(r.product_id || ''),
    orderId: String(r.order_id || ''),
    userId: String(r.user_id || ''),
    authorName: String(r.author_name || ''),
    rating: parseShopRating(r.rating),
    body: String(r.body || ''),
    photoUrl: String(r.photo_url || ''),
    status: isShopReviewStatus(r.status) ? r.status : 'pending',
    statusLabel: SHOP_REVIEW_STATUS_LABEL[r.status] ?? r.status,
    createdAt: Number(r.created_at) || 0,
    deletedAt: r.deleted_at ? Number(r.deleted_at) : 0,
  };
}

/** 평균 별점 — 공개 리뷰들의 (평균, 개수). 소수 첫째 자리까지 */
export function shopReviewSummary(ratings: number[]): { average: number; count: number } {
  const list = (ratings || []).map(parseShopRating).filter((n) => n >= 1);
  if (!list.length) return { average: 0, count: 0 };
  const sum = list.reduce((s, n) => s + n, 0);
  return { average: Math.round((sum / list.length) * 10) / 10, count: list.length };
}

/** 별점 표기 — '4.5' (정수면 '5.0') */
export function shopRatingText(n: number): string {
  const v = Number(n) || 0;
  return v.toFixed(1);
}

/** 주문 항목(items_json)에 이 상품(sku)이 들어 있는가 */
export function orderHasSku(itemsJson: string | null | undefined, sku: string): boolean {
  const want = String(sku || '').trim().toUpperCase();
  if (!want) return false;
  try {
    const arr = JSON.parse(String(itemsJson || '[]'));
    if (!Array.isArray(arr)) return false;
    return arr.some((i) => String((i as { sku?: unknown })?.sku ?? '').trim().toUpperCase() === want);
  } catch {
    return false;
  }
}

/** 휴대폰 번호 숫자만 */
export function reviewPhoneDigits(raw: unknown): string {
  return String(raw ?? '').replace(/[^0-9]/g, '');
}

/** 로그인 회원의 휴대폰과 주문 연락처가 같은 사람인가 (전체 번호 일치) */
export function reviewPhoneMatches(userPhone: unknown, orderPhone: unknown): boolean {
  const a = reviewPhoneDigits(userPhone);
  const b = reviewPhoneDigits(orderPhone);
  if (a.length < 9 || b.length < 9) return false;
  return a === b || a.slice(-10) === b.slice(-10);
}

export async function ensureShopReviewsSchema(db: D1Database): Promise<void> {
  for (const sql of SHOP_REVIEWS_DDL) {
    try {
      await db.prepare(sql).run();
    } catch {
      /* 이미 있음 · 무시 */
    }
  }
}
