import { optionalUser, requireUser } from '../../_lib/auth';
import { parseJsonArray } from '../../_lib/domain';
import { badRequest, json, readJson, vEnum, vStr } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

/** 커뮤니티 분류 — 앱의 CommunityKind 와 같은 값 (작업후기 · 기술공유 · 중고장터 · 셀프홍보) */
export const COMMUNITY_CATS = ['review', 'tip', 'market', 'promo'] as const;
const MAX_IMAGES = 10;
const MAX_IMAGE_TOTAL_CHARS = 4_000_000;
const IMAGE_RE = /^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i;

interface CommunityRow {
  id: string;
  author_id: string;
  cat: string;
  title: string;
  body: string;
  images_json: string;
  likes: number;
  created_at: number;
  author_name: string | null;
  author_initial: string | null;
  author_dong: string | null;
  author_role: string | null;
  author_photo: string | null;
}

function toPostDto(r: CommunityRow, viewerId: string | null) {
  return {
    id: r.id,
    authorId: r.author_id,
    authorName: r.author_name ?? '(탈퇴 회원)',
    authorInitial: r.author_initial ?? '?',
    authorDong: r.author_dong ?? '',
    authorRole: r.author_role ?? '',
    authorPhoto: r.author_photo ?? null,
    cat: r.cat,
    title: r.title,
    body: r.body,
    images: parseJsonArray(r.images_json),
    likes: r.likes,
    createdAt: r.created_at,
    mine: viewerId ? r.author_id === viewerId : false,
  };
}

/** GET /api/community — 커뮤니티 글 목록 (차단한 회원의 글은 숨긴다) */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const cat = url.searchParams.get('cat') ?? '';
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '100') || 100, 1), 300);

  const where: string[] = ['p.deleted_at IS NULL'];
  const bind: unknown[] = [];
  if ((COMMUNITY_CATS as readonly string[]).includes(cat)) {
    where.push('p.cat = ?');
    bind.push(cat);
  }
  if (q) {
    where.push('(p.title LIKE ? OR p.body LIKE ? OR u.name LIKE ?)');
    const like = `%${q}%`;
    bind.push(like, like, like);
  }
  if (viewer) {
    where.push(
      'p.author_id NOT IN (SELECT blocked_id FROM user_blocks WHERE blocker_id = ?) AND p.author_id NOT IN (SELECT blocker_id FROM user_blocks WHERE blocked_id = ?)',
    );
    bind.push(viewer.id, viewer.id);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `SELECT p.id, p.author_id, p.cat, p.title, p.body, p.images_json, p.likes, p.created_at,
            u.name AS author_name, u.initial AS author_initial, u.dong AS author_dong,
            u.role AS author_role, u.photo_uri AS author_photo
       FROM community_posts p LEFT JOIN users u ON u.id = p.author_id
      WHERE ${where.join(' AND ')}
      ORDER BY p.created_at DESC
      LIMIT ?`,
  )
    .bind(...bind)
    .all<CommunityRow>();

  const posts = (results ?? []).map((r) => toPostDto(r, viewer?.id ?? null));
  return json({ ok: true, posts, count: posts.length });
};

/** POST /api/community — 커뮤니티 글쓰기 (body: { cat, title, body?, images? }) */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const cat = vEnum(body.cat, '분류', COMMUNITY_CATS);
  const title = vStr(body.title, '제목', { min: 1, max: 80 });
  const text = body.body === undefined ? '' : vStr(body.body, '내용', { min: 0, max: 2000, optional: true });

  let images: string[] = [];
  if (body.images !== undefined && body.images !== null) {
    if (!Array.isArray(body.images)) throw badRequest('사진은 배열로 보내 주세요.');
    if (body.images.length > MAX_IMAGES) throw badRequest(`사진은 최대 ${MAX_IMAGES}장까지 올릴 수 있어요.`);
    let total = 0;
    images = body.images.map((img) => {
      if (typeof img !== 'string' || !IMAGE_RE.test(img.trim())) {
        throw badRequest('사진은 이미지(data:image/…) 또는 https 주소만 올릴 수 있어요.');
      }
      const s = img.trim();
      total += s.length;
      return s;
    });
    if (total > MAX_IMAGE_TOTAL_CHARS) throw badRequest('사진 용량이 너무 커요. 장수를 줄이거나 조금 작게 줄여 주세요.');
  }

  const now = Date.now();
  const id = `cp_${crypto.randomUUID()}`;
  await env.DB.prepare(
    `INSERT INTO community_posts (id, author_id, cat, title, body, images_json, likes, created_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
  )
    .bind(id, user.id, cat, title, text, JSON.stringify(images), now)
    .run();

  return json(
    {
      ok: true,
      post: {
        id,
        authorId: user.id,
        authorName: user.name,
        authorInitial: user.initial,
        authorDong: user.dong,
        authorRole: user.role,
        cat,
        title,
        body: text,
        images,
        likes: 0,
        createdAt: now,
        mine: true,
      },
    },
    201,
  );
};
