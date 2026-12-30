import { optionalUser, requireUser } from '../../_lib/auth';
import { MARKET_CATEGORIES, COMMUNITY_CATS, COMMUNITY_ANON_CATS, COMMUNITY_SELECT, anonDisplayName, toCommunityDto, likedPostIds, favoritedPostIds, type CommunityRow } from '../../_lib/community';
import { PROCESSES } from '../../_lib/domain';
import { badRequest, json, readJson, vEnum, vInt, vStr } from '../../_lib/http';
import { notifyAlertRulesForCommunity } from '../../_lib/alertMatch';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

export { COMMUNITY_CATS };
const MAX_IMAGES = 10;
const MAX_IMAGE_TOTAL_CHARS = 4_000_000;
const IMAGE_RE = /^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i;

/** GET /api/community — 커뮤니티 글 목록
 *  · 차단한 회원의 글 · 관리자 처리완료(hidden_at) 글 · 내가 신고한 글(기각 전)은 숨긴다
 *  · comments 는 삭제·숨김 댓글을 뺀 실제 개수 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const url = new URL(request.url);
  const cat = url.searchParams.get('cat') ?? '';
  const q = (url.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit') ?? '100') || 100, 1), 300);

  const where: string[] = ['p.deleted_at IS NULL', 'p.hidden_at IS NULL'];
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
    // 신고한 본인 화면에서만 즉시 숨김 — 관리자가 기각하면 다시 보인다
    where.push(
      "p.id NOT IN (SELECT target_id FROM reports WHERE reporter_id = ? AND target_type = 'community' AND status != '기각')",
    );
    bind.push(viewer.id);
  }
  bind.push(limit);

  const { results } = await env.DB.prepare(
    `${COMMUNITY_SELECT}
      WHERE ${where.join(' AND ')}
      ORDER BY p.created_at DESC
      LIMIT ?`,
  )
    .bind(...bind)
    .all<CommunityRow>();

  const rows = results ?? [];
  const ids = rows.map((r) => r.id);
  const [liked, favorited] = await Promise.all([
    likedPostIds(env.DB, viewer?.id ?? null, ids),
    favoritedPostIds(env.DB, viewer?.id ?? null, ids),
  ]);
  const posts = rows.map((r) => toCommunityDto(r, viewer?.id ?? null, liked.has(r.id), favorited.has(r.id)));
  return json({ ok: true, posts, count: posts.length });
};

/** POST /api/community — 커뮤니티 글쓰기 (body: { cat, title, body?, images?, process?, marketCategory?, price? }) */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);

  const cat = vEnum(body.cat, '분류', COMMUNITY_CATS);
  const title = vStr(body.title, '제목', { min: 1, max: 80 });
  const text = body.body === undefined ? '' : vStr(body.body, '내용', { min: 0, max: 2000, optional: true });

  // 공정 (작업후기 · 기술공유 · 셀프홍보) — 없으면 빈 문자열
  let process = '';
  if (body.process !== undefined && body.process !== null && body.process !== '') {
    process = vEnum(body.process, '공정', PROCESSES);
  }
  // 중고장터 분류 · 가격
  let marketCategory = '';
  let price: number | null = null;
  if (cat === 'market') {
    marketCategory =
      body.marketCategory === undefined || body.marketCategory === null || body.marketCategory === ''
        ? '기타'
        : vEnum(body.marketCategory, '중고장터 분류', MARKET_CATEGORIES);
    if (body.price !== undefined && body.price !== null && body.price !== '') {
      price = vInt(body.price, '가격', { min: 0, max: 1_000_000_000 });
    }
  }

  // 익명으로 올리기 — 현장톡 · 단가·일당 · 주의·미수금에서만 허용 (다른 카테고리는 무시)
  const anon = body.anon === true && (COMMUNITY_ANON_CATS as readonly string[]).includes(cat) ? 1 : 0;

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
    `INSERT INTO community_posts (id, author_id, cat, anon, process, market_category, price, title, body, images_json, likes, created_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
  )
    .bind(id, user.id, cat, anon, process, marketCategory, price, title, text, JSON.stringify(images), now)
    .run();

  // 키워드·공정 알림 기준에 맞는 사람들에게 알림함 + 푸시 (서버 매칭 · 실패해도 글쓰기는 유지)
  await notifyAlertRulesForCommunity(
    env,
    {
      id,
      author_id: user.id,
      cat,
      title,
      body: text,
      process,
      market_category: marketCategory,
      author_name: anon === 1 ? null : user.name,
    },
    now,
  );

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
        authorPhoto: user.photo_uri ?? null,
        cat,
        anon: anon === 1,
        process,
        marketCategory,
        price,
        title,
        body: text,
        images,
        likes: 0,
        liked: false,
        favorited: false,
        comments: 0,
        createdAt: now,
        closed: false,
        mine: true,
      },
    },
    201,
  );
};
