/**
 * POST /api/quote-admin/logout — Authorization: Bearer <token> 세션을 지운다.
 *  - 토큰이 이미 만료됐거나 없어도 { ok:true } 로 응답한다(로그아웃은 항상 성공).
 */

import { sha256Hex } from '../../_lib/auth';
import { json } from '../../_lib/http';
import { adminTokenFromRequest, deleteQuoteAdminSession } from '../../_lib/quote-admin';
import type { PagesContext } from '../../_lib/types';

export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const token = adminTokenFromRequest(request);
  if (token) {
    const tokenHash = await sha256Hex(token);
    await deleteQuoteAdminSession(env.DB, tokenHash);
  }
  return json({ ok: true });
};
