/**
 * POST /api/quote-admin/users/:id/reset-password — 대표(owner) 전용
 *  - 운영자의 비밀번호를 잊었을 때 새 임시 비밀번호를 만들어 이 응답에서 한 번만 돌려준다.
 *  - 반환: { ok:true, id, tempPassword } · 그 운영자의 기존 세션은 모두 끊는다.
 *  - 대표(owner) 계정은 400 owner_protected (대표는 설정의 ‘비밀번호 바꾸기’로 직접 바꾼다) · 없으면 404
 */

import { ApiError, json, notFound } from '../../../../_lib/http';
import {
  deleteSessionsForUser,
  genTempPassword,
  hashAdminPassword,
  normalizeAdminId,
  requireQuoteAdmin,
} from '../../../../_lib/quote-admin';
import type { QuoteAdminRow } from '../../../../_lib/quote-admin';
import type { PagesContext } from '../../../../_lib/types';

export const onRequestPost = async ({ request, env, params }: PagesContext): Promise<Response> => {
  await requireQuoteAdmin(request, env.DB, { owner: true });
  const id = normalizeAdminId(params && params.id);
  const row = await env.DB.prepare('SELECT * FROM quote_admin WHERE user_id = ?').bind(id).first<QuoteAdminRow>();
  if (!row) throw notFound('운영자 계정을 찾을 수 없어요.');
  if (row.role === 'owner') {
    throw new ApiError(400, 'owner_protected', '대표 계정의 비밀번호는 설정의 비밀번호 바꾸기에서 바꿔 주세요.');
  }

  const tempPassword = genTempPassword();
  const { salt, hash } = await hashAdminPassword(tempPassword);
  await env.DB
    .prepare('UPDATE quote_admin SET pw_salt = ?, pw_hash = ?, updated_at = ? WHERE user_id = ?')
    .bind(salt, hash, Date.now(), row.user_id)
    .run();
  await deleteSessionsForUser(env.DB, row.user_id);
  return json({ ok: true, id: row.user_id, tempPassword });
};
