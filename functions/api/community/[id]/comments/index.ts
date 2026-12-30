import { optionalUser, requireUser } from '../../../../_lib/auth';
import { COMMENT_SELECT, toCommentDto, type CommunityCommentRow } from '../../../../_lib/community';
import { json, notFound, readJson, vStr } from '../../../../_lib/http';
import { sendPushToUser } from '../../../../_lib/push';
import { pushSync } from '../../../../_lib/realtime';
import { noticeStmt } from '../../../../_lib/repo';
import { ensurePlatformSchema } from '../../../../_lib/schema';
import type { PagesContext } from '../../../../_lib/types';

interface PostLite {
  id: string;
  author_id: string;
  title: string;
  cat?: string | null;
  anon?: number | null;
  deleted_at: number | null;
  hidden_at?: number | null;
}

async function loadPost(env: PagesContext['env'], id: string): Promise<PostLite> {
  const post = await env.DB.prepare(
    'SELECT id, author_id, title, cat, anon, deleted_at, hidden_at FROM community_posts WHERE id = ?',
  )
    .bind(id)
    .first<PostLite>();
  if (!post || post.deleted_at || post.hidden_at) throw notFound('커뮤니티 글을 찾을 수 없어요.');
  return post;
}

/** 댓글 수 — 삭제·숨김 댓글 제외 (글 목록의 comments 와 같은 기준) */
async function countComments(env: PagesContext['env'], postId: string): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM community_comments WHERE post_id = ? AND deleted_at IS NULL AND hidden_at IS NULL',
  )
    .bind(postId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** GET /api/community/:id/comments — 댓글 목록 (내가 신고한 댓글은 내 화면에서만 숨김) */
export const onRequestGet = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const viewer = await optionalUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const postId = params.id;
  await loadPost(env, postId);

  const where = ['c.post_id = ?', 'c.deleted_at IS NULL', 'c.hidden_at IS NULL'];
  const bind: unknown[] = [postId];
  if (viewer) {
    where.push(
      "c.id NOT IN (SELECT target_id FROM reports WHERE reporter_id = ? AND target_type = 'comment' AND status != '기각')",
    );
    bind.push(viewer.id);
  }

  const { results } = await env.DB.prepare(
    `${COMMENT_SELECT}
      WHERE ${where.join(' AND ')}
      ORDER BY c.created_at ASC
      LIMIT 500`,
  )
    .bind(...bind)
    .all<CommunityCommentRow>();

  const comments = (results ?? []).map((r) => toCommentDto(r, viewer?.id ?? null));
  return json({ ok: true, comments, count: comments.length });
};

/** POST /api/community/:id/comments — 댓글 쓰기 (body: { body }) */
export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const postId = params.id;
  const post = await loadPost(env, postId);

  const payload = await readJson(request);
  const text = vStr(payload.body, '댓글', { min: 1, max: 500 });

  const now = Date.now();
  const id = `cc_${crypto.randomUUID()}`;
  const notifyAuthor = post.author_id !== user.id;
  const noticeTitle = '새 댓글이 달렸어요';
  const noticeBody = `${post.title} · ${user.name}: ${text.slice(0, 60)}`;
  const statements = [
    env.DB.prepare(
      `INSERT INTO community_comments (id, post_id, author_id, body, created_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
    ).bind(id, postId, user.id, text, now),
  ];
  if (notifyAuthor) {
    // 글쓴이에게 알림함 기록 + 알림을 누르면 그 글로 (link: /post/:id)
    statements.push(noticeStmt(env.DB, post.author_id, 'community', noticeTitle, noticeBody, now, `/post/${postId}`));
  }
  await env.DB.batch(statements);

  if (notifyAuthor) {
    await Promise.all([
      pushSync(env, post.author_id).catch(() => {}),
      sendPushToUser(env, post.author_id, {
        title: noticeTitle,
        body: noticeBody,
        data: { type: 'comment', postId },
      }).catch(() => {}),
    ]);
  }

  const comment = toCommentDto(
    {
      id,
      post_id: postId,
      author_id: user.id,
      body: text,
      created_at: now,
      author_name: user.name,
      author_initial: user.initial,
      author_photo: user.photo_uri ?? null,
    },
    user.id,
  );
  const count = await countComments(env, postId);
  return json({ ok: true, comment, count }, 201);
};
