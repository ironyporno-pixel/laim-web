import { requireUser } from '../../_lib/auth';
import { badRequest, conflict, json, notFound, readJson, vStr } from '../../_lib/http';
import { ensurePlatformSchema } from '../../_lib/schema';
import type { PagesContext } from '../../_lib/types';

interface BlockRow {
  blocked_id: string;
  created_at: number;
  name: string | null;
  initial: string | null;
  dong: string | null;
  role: string | null;
  photo_uri: string | null;
}

/** GET /api/blocks — 내가 차단한 회원 목록 */
export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const { results } = await env.DB.prepare(
    `SELECT b.blocked_id, b.created_at, u.name, u.initial, u.dong, u.role, u.photo_uri
       FROM user_blocks b LEFT JOIN users u ON u.id = b.blocked_id
      WHERE b.blocker_id = ?
      ORDER BY b.created_at DESC
      LIMIT 200`,
  )
    .bind(user.id)
    .all<BlockRow>();

  const blocks = (results ?? []).map((b) => ({
    blockedId: b.blocked_id,
    name: b.name ?? '(탈퇴 회원)',
    initial: b.initial ?? '?',
    dong: b.dong ?? '',
    role: b.role ?? '',
    photoUri: b.photo_uri ?? null,
    createdAt: b.created_at,
  }));
  return json({ ok: true, blocks, count: blocks.length });
};

/** POST /api/blocks — 회원 차단 (body: { blockedId }) */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { user } = await requireUser(request, env.DB);
  await ensurePlatformSchema(env.DB);
  const body = await readJson(request);
  const blockedId = vStr(body.blockedId, '차단할 회원', { min: 1, max: 80 });
  if (blockedId === user.id) throw badRequest('본인은 차단할 수 없어요.');

  const target = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(blockedId).first<{ id: string }>();
  if (!target) throw notFound('차단할 회원을 찾을 수 없어요.');

  const existing = await env.DB.prepare(
    'SELECT 1 AS x FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?',
  )
    .bind(user.id, blockedId)
    .first<{ x: number }>();
  if (existing) throw conflict('이미 차단한 회원이에요.');

  await env.DB.prepare('INSERT INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
    .bind(user.id, blockedId, Date.now())
    .run();
  return json({ ok: true, blockedId }, 201);
};
