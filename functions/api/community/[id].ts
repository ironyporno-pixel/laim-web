import { optionalUser, requireUser } from '../../_lib/auth';
import {
  COMMUNITY_SELECT,
  MARKET_CATEGORIES,
  likedPostIds,
  favoritedPostIds,
  toCommunityDto,
  type CommunityRow,
} from '../../_lib/community';
import { badRequest, forbidden, json, notFound, readJson, vEnum, vInt, vStr } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

interface PostLite {
  id: string;
  author_id: string;
  cat: string;
  deleted_at: number | null;
  hidden_at?: number | null;
}

const IMAGE_RE = /^(data:image\/[a-z0-9.+-]+;base64,|https:\/\/)/i;

/** GET /api/community/:id — 커뮤니티 글 상세 (삭제·숨김·내가 신고한 글이면 404) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare(
    `${COMMUNITY_SELECT}
      WHERE p.id = ? AND p.deleted_at IS NULL AND p.hidden_at IS NULL`,
  )
    .bind(params.id)
    .first<CommunityRow>();
  if (!row) throw notFound('커뮤니티 글을 찾을 수 없어요.');

  if (viewer) {
    const reported = await env.DB.prepare(
      `SELECT id FROM reports
        WHERE reporter_id = ? AND target_type = 'community' AND target_id = ? AND status != '기각'
        LIMIT 1`,
    )
      .bind(viewer.id, row.id)
      .first<{ id: string }>();
    if (reported) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  }

  const liked = await likedPostIds(env.DB, viewer?.id ?? null, [row.id]);
  const favorited = await favoritedPostIds(env.DB, viewer?.id ?? null, [row.id]);
  return json({ ok: true, post: toCommunityDto(row, viewer?.id ?? null, liked.has(row.id), favorited.has(row.id)) });
};

/**
 * PATCH /api/community/:id — 내 장터·나눔 글 수정 · 거래완료 표시
 *  · body: { title?, body?, images?, price?, marketCategory?, closed? }
 *  · 지금은 장터·나눔(cat = 'market') 글만 지원한다
 */
export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT id, author_id, cat, deleted_at FROM community_posts WHERE id = ?')
    .bind(params.id)
    .first<PostLite>();
  if (!row || row.deleted_at) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  if (row.author_id !== user.id) throw forbidden('내가 쓴 글만 고칠 수 있어요.');
  if (row.cat !== 'market') throw badRequest('지금은 장터·나눔 글만 수정하거나 거래완료로 바꿀 수 있어요.');

  const body = await readJson(request);
  const sets: string[] = [];
  const bind: unknown[] = [];

  if (body.title !== undefined) {
    sets.push('title = ?');
    bind.push(vStr(body.title, '제목', { min: 1, max: 80 }));
  }
  if (body.body !== undefined) {
    sets.push('body = ?');
    bind.push(vStr(body.body, '내용', { min: 0, max: 2000, optional: true }));
  }
  if (body.marketCategory !== undefined) {
    sets.push('market_category = ?');
    bind.push(vEnum(body.marketCategory, '중고장터 분류', MARKET_CATEGORIES));
  }
  if (body.price !== undefined) {
    sets.push('price = ?');
    bind.push(body.price === null || body.price === '' ? null : vInt(body.price, '가격', { min: 0, max: 1_000_000_000 }));
  }
  if (body.images !== undefined) {
    if (!Array.isArray(body.images)) throw badRequest('사진은 배열로 보내 주세요.');
    if (body.images.length > 10) throw badRequest('사진은 최대 10장까지 올릴 수 있어요.');
    let total = 0;
    const images = body.images.map((img) => {
      if (typeof img !== 'string' || !IMAGE_RE.test(img.trim())) {
        throw badRequest('사진은 이미지(data:image/…) 또는 https 주소만 올릴 수 있어요.');
      }
      const s = img.trim();
      total += s.length;
      return s;
    });
    if (total > 4_000_000) throw badRequest('사진 용량이 너무 커요. 장수를 줄이거나 조금 작게 줄여 주세요.');
    sets.push('images_json = ?');
    bind.push(JSON.stringify(images));
  }
  if (body.closed !== undefined) {
    if (typeof body.closed !== 'boolean') throw badRequest('거래완료 표시는 true/false 로 보내 주세요.');
    sets.push('closed_at = ?');
    bind.push(body.closed ? Date.now() : null);
  }

  if (sets.length > 0) {
    bind.push(row.id);
    await env.DB.prepare(`UPDATE community_posts SET ${sets.join(', ')} WHERE id = ?`).bind(...bind).run();
  }

  const updated = await env.DB.prepare(
    `${COMMUNITY_SELECT}
      WHERE p.id = ? AND p.deleted_at IS NULL AND p.hidden_at IS NULL`,
  )
    .bind(row.id)
    .first<CommunityRow>();
  if (!updated) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  const liked = await likedPostIds(env.DB, user.id, [updated.id]);
  const favorited = await favoritedPostIds(env.DB, user.id, [updated.id]);
  return json({ ok: true, post: toCommunityDto(updated, user.id, liked.has(updated.id), favorited.has(updated.id)) });
};

/** DELETE /api/community/:id — 내 커뮤니티 글 삭제 (소프트 삭제: deleted_at 기록) */
export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const row = await env.DB.prepare('SELECT id, author_id, deleted_at FROM community_posts WHERE id = ?')
    .bind(params.id)
    .first<PostLite>();
  if (!row || row.deleted_at) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  if (row.author_id !== user.id) throw forbidden('내가 쓴 글만 삭제할 수 있어요.');

  await env.DB.prepare('UPDATE community_posts SET deleted_at = ? WHERE id = ?').bind(Date.now(), row.id).run();
  return json({ ok: true, deleted: row.id });
};
