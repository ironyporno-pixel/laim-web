/** 커뮤니티 글 · 댓글 DTO 공통 도우미 */

import { parseJsonArray } from './domain';
import type { D1Database } from './types';

/**
 * 커뮤니티 분류 — 앱의 CommunityKind 와 같은 값 (2026-12-30 8대 메뉴 개편)
 *  · review 현장톡 · pay 단가·일당 · warn 주의·미수금 · sos 현장 SOS · tip 시공 노하우 · market 장터·나눔 · promo 팀·업체 홍보
 *  · '전체·인기'는 모아보기 피드라 글쓰기 cat 이 아니다.
 */
export const COMMUNITY_CATS = ['review', 'pay', 'warn', 'sos', 'tip', 'market', 'promo'] as const;
/** 익명으로 올릴 수 있는 카테고리 — 현장톡 · 단가·일당 · 주의·미수금 */
export const COMMUNITY_ANON_CATS = ['review', 'pay', 'warn'] as const;
/** 중고장터 분류 — 앱의 MarketCategory 와 같은 값 */
export const MARKET_CATEGORIES = ['남은 자재', '중고 공구', '기타'] as const;

export interface CommunityRow {
  id: string;
  author_id: string;
  cat: string;
  anon?: number | null;
  process?: string | null;
  market_category?: string | null;
  price?: number | null;
  title: string;
  body: string;
  images_json: string;
  likes: number;
  created_at: number;
  closed_at?: number | null;
  comments_count?: number | null;
  author_name: string | null;
  author_initial: string | null;
  author_dong: string | null;
  author_role: string | null;
  author_photo: string | null;
}

export interface CommunityCommentRow {
  id: string;
  post_id: string;
  author_id: string;
  body: string;
  created_at: number;
  author_name: string | null;
  author_initial: string | null;
  author_photo: string | null;
}

/** 커뮤니티 글 SELECT (댓글 수는 삭제·숨김 댓글을 뺀 실제 개수) */
export const COMMUNITY_SELECT = `SELECT p.id, p.author_id, p.cat, p.anon, p.process, p.market_category, p.price, p.title, p.body,
       p.images_json,
       (SELECT COUNT(*) FROM community_likes l WHERE l.post_id = p.id) AS likes,
       p.created_at, p.closed_at,
       u.name AS author_name, u.initial AS author_initial, u.dong AS author_dong,
       u.role AS author_role, u.photo_uri AS author_photo,
       (SELECT COUNT(*) FROM community_comments c
         WHERE c.post_id = p.id AND c.deleted_at IS NULL AND c.hidden_at IS NULL) AS comments_count
  FROM community_posts p LEFT JOIN users u ON u.id = p.author_id`;

/** 익명 글의 표시 이름 — 공정이 있으면 '익명의 ○○ 작업자', 없으면 '익명의 현장 작업자' */
export function anonDisplayName(process?: string | null): string {
  const p = (process ?? '').trim();
  return p ? `익명의 ${p} 작업자` : '익명의 현장 작업자';
}

export function toCommunityDto(r: CommunityRow, viewerId: string | null, liked = false, favorited = false) {
  const mine = viewerId ? r.author_id === viewerId : false;
  const anonymous = Number(r.anon ?? 0) === 1 && (COMMUNITY_ANON_CATS as readonly string[]).includes(r.cat);
  // 익명 글은 본인에게만 실제 이름을 보여 주고, 다른 사람에게는 작성자 정보를 내리지 않는다
  const hide = anonymous && !mine;
  return {
    id: r.id,
    authorId: hide ? null : r.author_id,
    authorName: hide ? anonDisplayName(r.process) : r.author_name ?? '(탈퇴 회원)',
    authorInitial: hide ? '익' : r.author_initial ?? '?',
    authorDong: hide ? '' : r.author_dong ?? '',
    authorRole: hide ? '' : r.author_role ?? '',
    authorPhoto: hide ? null : r.author_photo ?? null,
    cat: r.cat,
    anon: anonymous,
    process: r.process ?? '',
    marketCategory: r.market_category ?? '',
    price: r.price ?? null,
    title: r.title,
    body: r.body,
    images: parseJsonArray(r.images_json),
    likes: r.likes,
    liked: !!liked,
    // 찜(북마크) — 좋아요와 별개, 사람마다 글 하나에 한 번
    favorited: !!favorited,
    comments: Number(r.comments_count ?? 0),
    createdAt: r.created_at,
    closed: !!r.closed_at,
    closedAt: r.closed_at ?? null,
    mine,
  };
}

export function toCommentDto(r: CommunityCommentRow, viewerId: string | null) {
  return {
    id: r.id,
    postId: r.post_id,
    authorId: r.author_id,
    authorName: r.author_name ?? '(탈퇴 회원)',
    authorInitial: r.author_initial ?? '?',
    authorPhoto: r.author_photo ?? null,
    body: r.body,
    createdAt: r.created_at,
    mine: viewerId ? r.author_id === viewerId : false,
  };
}

export const COMMENT_SELECT = `SELECT c.id, c.post_id, c.author_id, c.body, c.created_at,
       u.name AS author_name, u.initial AS author_initial, u.photo_uri AS author_photo
  FROM community_comments c LEFT JOIN users u ON u.id = c.author_id`;

/** 신고한 본인에게만 목록에서 숨길 때 쓰는 id 집합 (기각 제외) */
export { reportedTargetIdSet } from './reports';

/** 내가 좋아요 누른 글 id 집합 — 목록·상세 DTO 의 liked 값에 쓴다 */
export async function likedPostIds(db: D1Database, viewerId: string | null, postIds: string[]): Promise<Set<string>> {
  const set = new Set<string>();
  if (!viewerId || postIds.length === 0) return set;
  const CHUNK = 80;
  for (let i = 0; i < postIds.length; i += CHUNK) {
    const ids = postIds.slice(i, i + CHUNK);
    const ph = ids.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT post_id FROM community_likes WHERE user_id = ? AND post_id IN (${ph})`)
      .bind(viewerId, ...ids)
      .all<{ post_id: string }>();
    for (const r of res.results ?? []) set.add(r.post_id);
  }
  return set;
}

/** 내가 찜한 커뮤니티 글 id 집합 — 목록·상세 DTO 의 favorited 값에 쓴다 */
export async function favoritedPostIds(db: D1Database, viewerId: string | null, postIds: string[]): Promise<Set<string>> {
  const set = new Set<string>();
  if (!viewerId || postIds.length === 0) return set;
  const CHUNK = 80;
  for (let i = 0; i < postIds.length; i += CHUNK) {
    const ids = postIds.slice(i, i + CHUNK);
    const ph = ids.map(() => '?').join(',');
    const res = await db
      .prepare(`SELECT post_id FROM community_favorites WHERE user_id = ? AND post_id IN (${ph})`)
      .bind(viewerId, ...ids)
      .all<{ post_id: string }>();
    for (const r of res.results ?? []) set.add(r.post_id);
  }
  return set;
}
