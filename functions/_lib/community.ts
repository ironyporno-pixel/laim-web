/** 커뮤니티 글 · 댓글 DTO 공통 도우미 */

import { parseJsonArray } from './domain';

/** 커뮤니티 분류 — 앱의 CommunityKind 와 같은 값 (작업후기 · 기술공유 · 중고장터 · 셀프홍보) */
export const COMMUNITY_CATS = ['review', 'tip', 'market', 'promo'] as const;
/** 중고장터 분류 — 앱의 MarketCategory 와 같은 값 */
export const MARKET_CATEGORIES = ['남은 자재', '중고 공구', '기타'] as const;

export interface CommunityRow {
  id: string;
  author_id: string;
  cat: string;
  process?: string | null;
  market_category?: string | null;
  price?: number | null;
  title: string;
  body: string;
  images_json: string;
  likes: number;
  created_at: number;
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
export const COMMUNITY_SELECT = `SELECT p.id, p.author_id, p.cat, p.process, p.market_category, p.price, p.title, p.body,
       p.images_json, p.likes, p.created_at,
       u.name AS author_name, u.initial AS author_initial, u.dong AS author_dong,
       u.role AS author_role, u.photo_uri AS author_photo,
       (SELECT COUNT(*) FROM community_comments c
         WHERE c.post_id = p.id AND c.deleted_at IS NULL AND c.hidden_at IS NULL) AS comments_count
  FROM community_posts p LEFT JOIN users u ON u.id = p.author_id`;

export function toCommunityDto(r: CommunityRow, viewerId: string | null) {
  return {
    id: r.id,
    authorId: r.author_id,
    authorName: r.author_name ?? '(탈퇴 회원)',
    authorInitial: r.author_initial ?? '?',
    authorDong: r.author_dong ?? '',
    authorRole: r.author_role ?? '',
    authorPhoto: r.author_photo ?? null,
    cat: r.cat,
    process: r.process ?? '',
    marketCategory: r.market_category ?? '',
    price: r.price ?? null,
    title: r.title,
    body: r.body,
    images: parseJsonArray(r.images_json),
    likes: r.likes,
    comments: Number(r.comments_count ?? 0),
    createdAt: r.created_at,
    mine: viewerId ? r.author_id === viewerId : false,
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
