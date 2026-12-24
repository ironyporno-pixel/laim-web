/**
 * /api/quote-admin/users/:id — 대표(owner) 전용 운영자 계정 변경
 *  - PATCH : { active: true|false } 사용 중지 / 다시 사용 (중지하면 그 운영자의 세션을 모두 끊는다)
 *  - DELETE: 운영자 계정 삭제 (세션도 함께 삭제)
 *  - 대표(owner) 계정은 이 경로로 바꾸거나 삭제할 수 없다 → 400 owner_protected
 */

import { ApiError, badRequest, json, notFound, readJson } from '../../../../_lib/http';
import {
  deleteSessionsForUser,
  normalizeAdminId,
  requireQuoteAdmin,
} from '../../../../_lib/quote-admin';
import type { QuoteAdminRow } from '../../../../_lib/quote-admin';
import type { PagesContext } from '../../../../_lib/types';

function parseActive(value: unknown): boolean {
  if (value === undefined) throw badRequest('active 값(true/false)을 보내 주세요.');
  if (value === true || value === 1 || value === '1' || value === 'true') return true;
  if (value === false || value === 0 || value === '0' || value === 'false') return false;
  throw badRequest('active 값은 true/false 여야 해요.');
}

async function findTarget(env: PagesContext['env'], rawId: unknown): Promise<QuoteAdminRow> {
  const id = normalizeAdminId(rawId);
  const row = await env.DB.prepare('SELECT * FROM quote_admin WHERE user_id = ?').bind(id).first<QuoteAdminRow>();
  if (!row) throw notFound('운영자 계정을 찾을 수 없어요.');
  if (row.role === 'owner') {
    throw new ApiError(400, 'owner_protected', '대표 계정은 중지하거나 삭제할 수 없어요.');
  }
  return row;
}

export const onRequestPatch = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { admin } = await requireQuoteAdmin(request, env.DB, { owner: true });
  const target = await findTarget(env, params && params.id);
  if (target.user_id === admin.user_id) {
    throw new ApiError(400, 'owner_protected', '대표 계정은 중지할 수 없어요.');
  }
  const body = await readJson(request);
  const active = parseActive(body.active);
  await env.DB
    .prepare('UPDATE quote_admin SET active = ?, updated_at = ? WHERE user_id = ?')
    .bind(active ? 1 : 0, Date.now(), target.user_id)
    .run();
  if (!active) await deleteSessionsForUser(env.DB, target.user_id);
  return json({ ok: true, id: target.user_id, active });
};

export const onRequestDelete = async ({ request, env, params }: PagesContext): Promise<Response> => {
  const { admin } = await requireQuoteAdmin(request, env.DB, { owner: true });
  const target = await findTarget(env, params && params.id);
  if (target.user_id === admin.user_id) {
    throw new ApiError(400, 'owner_protected', '대표 계정은 삭제할 수 없어요.');
  }
  await deleteSessionsForUser(env.DB, target.user_id);
  await env.DB.prepare('DELETE FROM quote_admin WHERE user_id = ?').bind(target.user_id).run();
  return json({ ok: true, id: target.user_id, deleted: true });
};
