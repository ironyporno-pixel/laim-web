/**
 * GET /api/quote-admin/me — Authorization: Bearer <token>
 *  - 반환: { ok:true, id, role }  (role: 'owner' | 'operator')
 *  - 세션 없음/만료/사용 중지 401 session_expired
 */

import { json } from '../../_lib/http';
import { requireQuoteAdmin } from '../../_lib/quote-admin';
import type { PagesContext } from '../../_lib/types';

export const onRequestGet = async ({ request, env }: PagesContext): Promise<Response> => {
  const { admin } = await requireQuoteAdmin(request, env.DB);
  return json({ ok: true, id: admin.user_id, role: admin.role });
};
