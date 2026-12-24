/**
 * POST /api/quote-admin/change-password — 내 비밀번호 바꾸기 (대표·운영자 모두 가능)
 *  - body: { oldPw, newPw }
 *  - 지금 비밀번호가 틀리면 400 wrong_password, 새 비밀번호가 4자 미만이면 400
 *  - 바꾼 뒤에는 지금 쓰는 이 세션만 남기고 다른 기기의 세션은 끊는다.
 */

import { ApiError, badRequest, json, readJson } from '../../_lib/http';
import {
  deleteSessionsForUser,
  hashAdminPassword,
  isValidAdminPw,
  QUOTE_ADMIN_PW_MAX,
  QUOTE_ADMIN_PW_MIN,
  requireQuoteAdmin,
  verifyAdminPassword,
} from '../../_lib/quote-admin';
import type { PagesContext } from '../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { admin, tokenHash } = await requireQuoteAdmin(request, env.DB);
  const body = await readJson(request);

  const oldPw = typeof body.oldPw === 'string' ? body.oldPw : '';
  const newPw = typeof body.newPw === 'string' ? body.newPw : '';
  if (!oldPw) throw badRequest('지금 쓰는 비밀번호를 입력해 주세요.');
  if (!isValidAdminPw(newPw)) {
    throw badRequest(`새 비밀번호는 ${QUOTE_ADMIN_PW_MIN}자 이상 ${QUOTE_ADMIN_PW_MAX}자 이하로 정해 주세요.`, { newPw: 'format' });
  }
  const match = await verifyAdminPassword(oldPw, admin);
  if (!match) throw new ApiError(400, 'wrong_password', '지금 비밀번호가 맞지 않아요. 다시 확인해 주세요.');
  if (oldPw === newPw) throw badRequest('지금 비밀번호와 다른 새 비밀번호를 정해 주세요.', { newPw: 'same' });

  const { salt, hash } = await hashAdminPassword(newPw);
  await env.DB
    .prepare('UPDATE quote_admin SET pw_salt = ?, pw_hash = ?, updated_at = ? WHERE user_id = ?')
    .bind(salt, hash, Date.now(), admin.user_id)
    .run();
  await deleteSessionsForUser(env.DB, admin.user_id, tokenHash);
  return json({ ok: true });
};
