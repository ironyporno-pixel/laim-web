import { requireUser } from '../../_lib/auth';
import { json } from '../../_lib/http';
import type { PagesContext } from '../../_lib/types';

/** POST /api/auth/logout — 지금 세션 토큰만 지운다 */
export const onRequestPost = async ({ request, env }: PagesContext): Promise<Response> => {
  const { tokenHash } = await requireUser(request, env.DB);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  return json({ ok: true });
};
